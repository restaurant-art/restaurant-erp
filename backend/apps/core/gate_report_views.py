"""Read-only, branch-scoped vehicle movement reports."""
import re
from datetime import datetime, time, timedelta

from django.db.models import Case, DateTimeField, F, Q, When
from django.utils import timezone
from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from .cloud_views import _access
from .gate_views import allowed, as_record
from .models import GateVisit


class ReportInput(serializers.Serializer):
    from_date = serializers.DateField(required=False)
    to_date = serializers.DateField(required=False)
    basis = serializers.ChoiceField(choices=['either', 'entry', 'exit'], default='either')
    status = serializers.ChoiceField(choices=['all', 'inside', 'pending', 'approved', 'exited'], default='all')
    query = serializers.CharField(max_length=200, allow_blank=True, default='')
    page = serializers.IntegerField(min_value=1, default=1)
    page_size = serializers.IntegerField(min_value=1, max_value=500, default=20)

    def validate(self, data):
        data.setdefault('from_date', timezone.localdate())
        data.setdefault('to_date', timezone.localdate())
        if data['from_date'] > data['to_date']:
            raise serializers.ValidationError('From date must be on or before To date.')
        try:
            zone = timezone.get_current_timezone()
            data['start'] = timezone.make_aware(datetime.combine(data['from_date'], time.min), zone)
            data['end'] = timezone.make_aware(datetime.combine(data['to_date'] + timedelta(days=1), time.min), zone)
        except (ValueError, OverflowError):
            raise serializers.ValidationError('Choose a valid report date range.')
        return data


def actor_name(actor):
    return (actor.get_full_name() or actor.username) if actor else ''


def report_record(visit, now):
    record = as_record(visit)
    outgoing = getattr(visit, 'exit', None)
    finished = outgoing.exited_at if outgoing else None
    record['duration_seconds'] = max(0, int(((finished or now) - visit.entered_at).total_seconds()))
    if outgoing:
        record['exit'].update({
            'requested_at': outgoing.created_at,
            'requested_by_name': actor_name(outgoing.requested_by),
            'approved_by_name': actor_name(outgoing.approved_by),
            'exited_by_name': actor_name(outgoing.exited_by),
        })
    return record


@api_view(['GET'])
@permission_classes([IsAuthenticated])
def report(request):
    store = str(request.query_params.get('store_id') or '')
    if not store or not allowed(_access(request), store, 'view'):
        return Response({'error': 'Gate access is not allowed for this branch.'}, status=403)
    serializer = ReportInput(data=request.query_params)
    serializer.is_valid(raise_exception=True)
    options = serializer.validated_data
    entry_range = Q(entered_at__gte=options['start'], entered_at__lt=options['end'])
    exit_range = Q(exit__exited_at__gte=options['start'], exit__exited_at__lt=options['end'])
    date_filter = entry_range if options['basis'] == 'entry' else exit_range if options['basis'] == 'exit' else entry_range | exit_range
    qs = GateVisit.objects.filter(date_filter, store_id=store)
    status = options['status']
    if status == 'inside':
        qs = qs.exclude(status='EXITED')
    elif status == 'pending':
        qs = qs.filter(status='PENDING_APPROVAL', exit__approved_at__isnull=True)
    elif status == 'approved':
        qs = qs.exclude(status='EXITED').filter(exit__approved_at__isnull=False)
    elif status == 'exited':
        qs = qs.filter(status='EXITED')
    query = options['query'].strip()
    if query:
        search = Q(vehicle_number__icontains=query) | Q(driver_name__icontains=query) | Q(driver_phone__icontains=query) | Q(supplier_name__icontains=query) | Q(purpose__icontains=query) | Q(bills__number__icontains=query) | Q(exit__document_number__icontains=query) | Q(exit__purpose__icontains=query)
        vehicle = re.sub(r'[^A-Z0-9]', '', query.upper())
        if vehicle:
            search |= Q(vehicle_number__icontains=vehicle)
        reference = re.fullmatch(r'(GIN|GOUT)-([0-9A-F]{1,12})', query.upper())
        if reference:
            prefix = reference[2]
            prefix = prefix[:8] + ('-' + prefix[8:] if len(prefix) > 8 else '')
            search |= Q(**{('pk__istartswith' if reference[1] == 'GIN' else 'exit__pk__istartswith'): prefix})
        qs = qs.filter(search).distinct()
    count = qs.count()
    summary = {'visits': count, 'gate_ins': qs.filter(entry_range).count(),
               'gate_outs': qs.filter(exit_range).count(), 'inside': qs.exclude(status='EXITED').count()}
    activity = F('entered_at') if options['basis'] == 'entry' else F('exit__exited_at') if options['basis'] == 'exit' else Case(When(exit_range, then=F('exit__exited_at')), default=F('entered_at'), output_field=DateTimeField())
    qs = qs.annotate(report_activity=activity).order_by('-report_activity', '-pk').select_related(
        'entered_by', 'exit', 'exit__requested_by', 'exit__approved_by', 'exit__exited_by').prefetch_related('bills')
    offset = (options['page'] - 1) * options['page_size']
    now = timezone.now()
    return Response({'store_id': store, 'results': [report_record(visit, now) for visit in qs[offset:offset + options['page_size']]],
                     'count': count, 'summary': summary, 'page': options['page'], 'page_size': options['page_size'],
                     'next_page': options['page'] + 1 if offset + options['page_size'] < count else None,
                     'filters': {key: options[key] for key in ('from_date', 'to_date', 'basis', 'status', 'query')},
                     'timezone': timezone.get_current_timezone_name(), 'generated_at': now})
