from datetime import datetime
from zoneinfo import ZoneInfo

from django.test import TestCase
from rest_framework.test import APIClient

from apps.core.models import GateAudit, GateBill, GateExit, GateVisit, SharedAppState, User


class GateReportTests(TestCase):
    def setUp(self):
        self.guard = User.objects.create_user(username='reporter', email='reporter@test.local', user_type='cashier')
        SharedAppState.objects.create(state_key='vestora-stores', state_value=[{'id': 'A'}, {'id': 'B'}])
        SharedAppState.objects.create(state_key='vestora-users', state_value=[{'email': self.guard.email, 'storeId': 'A', 'role': 'Guard'}])
        SharedAppState.objects.create(state_key='vestora-custom-roles', state_value=[{'name': 'Guard', 'storeId': 'A', 'modules': ['inventory'], 'permissions': ['access:inventory:gate-pass']}])
        self.client = APIClient()
        self.client.force_authenticate(self.guard)

    def at(self, value):
        return datetime.fromisoformat(value).replace(tzinfo=ZoneInfo('Asia/Kolkata'))

    def visit(self, vehicle='KL01AB1234', entered='2026-12-07T10:00:00', exited=None, **kwargs):
        visit = GateVisit.objects.create(store_id=kwargs.pop('store_id', 'A'), vehicle_number=vehicle,
            vehicle_type='Truck', driver_name='Asha', supplier_name='Malabar Trading', purpose='Purchase Delivery',
            entered_by=self.guard, entered_at=self.at(entered), status='EXITED' if exited else 'INSIDE', **kwargs)
        if exited:
            GateExit.objects.create(visit=visit, purpose='Empty Vehicle', requested_by=self.guard,
                exited_by=self.guard, exited_at=self.at(exited), document_number='OUT-42')
        return visit

    def report(self, **params):
        return self.client.get('/api/gate/report/', {'store_id': 'A', 'from_date': '2026-12-07', 'to_date': '2026-12-07', **params})

    def test_local_date_boundaries_overnight_exits_and_summary(self):
        overnight = self.visit(entered='2026-12-06T23:00:00', exited='2026-12-07T01:30:00')
        start = self.visit('KL02AB1234', entered='2026-12-07T00:00:00')
        self.visit('KL03AB1234', entered='2026-12-07T23:59:59')
        self.visit('KL04AB1234', entered='2026-12-08T00:00:00')
        self.visit('KL05AB1234', store_id='B')
        response = self.report()
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data['count'], 3)
        self.assertEqual(response.data['summary'], {'visits': 3, 'gate_ins': 2, 'gate_outs': 1, 'inside': 2})
        self.assertEqual(response.data['timezone'], 'Asia/Kolkata')
        row = next(row for row in response.data['results'] if row['id'] == str(overnight.pk))
        self.assertEqual(row['duration_seconds'], 9000)
        self.assertEqual(row['exit']['exited_by_name'], 'reporter')
        self.assertEqual(self.report(basis='entry').data['count'], 2)
        exited = self.report(basis='exit').data['results']
        self.assertEqual([row['id'] for row in exited], [str(overnight.pk)])
        self.assertIn(str(start.pk), [row['id'] for row in response.data['results']])
        self.assertEqual(GateAudit.objects.count(), 0)

    def test_search_matches_formatted_vehicles_bills_passes_and_status(self):
        visit = self.visit(exited='2026-12-07T11:00:00')
        GateBill.objects.bulk_create([GateBill(visit=visit, number='INV-42'), GateBill(visit=visit, number='INV-420')])
        for query in ['kl 01 ab 1234', 'asha', 'malabar', 'INV-42', 'OUT-42', f'GIN-{visit.pk.hex[:12].upper()}', f'GOUT-{visit.exit.pk.hex[:12].upper()}']:
            result = self.report(query=query)
            self.assertEqual(result.status_code, 200, result.data)
            self.assertEqual(result.data['count'], 1, query)
        pending = self.visit('KL02AB1234')
        pending.status = 'PENDING_APPROVAL'
        pending.save(update_fields=['status'])
        outgoing = GateExit.objects.create(visit=pending, purpose='Goods Dispatch', requested_by=self.guard)
        self.assertEqual(self.report(status='pending').data['count'], 1)
        outgoing.approved_by = self.guard
        outgoing.approved_at = self.at('2026-12-07T12:00:00')
        outgoing.save()
        self.assertEqual(self.report(status='pending').data['count'], 0)
        self.assertEqual(self.report(status='approved').data['count'], 1)
        self.assertEqual(self.report(status='inside').data['count'], 1)
        self.assertEqual(self.report(status='exited').data['count'], 1)

    def test_report_paginates_all_history_beyond_register_limit(self):
        GateVisit.objects.bulk_create([GateVisit(store_id='A', vehicle_number=f'KL{i:08d}', vehicle_type='Van',
            driver_name='Driver', purpose='Purchase Delivery', entered_by=self.guard, status='EXITED',
            entered_at=self.at('2026-12-07T10:00:00')) for i in range(1003)])
        ids = []
        for page, expected in [(1, 500), (2, 500), (3, 3)]:
            response = self.report(page=page, page_size=500)
            self.assertEqual(response.status_code, 200, response.data)
            self.assertEqual(response.data['count'], 1003)
            self.assertEqual(len(response.data['results']), expected)
            ids.extend(row['id'] for row in response.data['results'])
        self.assertEqual(len(set(ids)), 1003)
        self.assertIsNone(response.data['next_page'])

    def test_report_requires_branch_gate_access_and_never_accepts_writes(self):
        self.visit()
        self.assertEqual(self.report(store_id='B').status_code, 403)
        self.assertEqual(self.client.post('/api/gate/report/', {'store_id': 'A'}).status_code, 405)
        roles = SharedAppState.objects.get(state_key='vestora-custom-roles')
        roles.state_value[0]['permissions'] = ['access:inventory:create']
        roles.save()
        self.assertEqual(self.report().status_code, 403)
        self.client.force_authenticate(None)
        self.assertIn(self.report().status_code, [401, 403])
        self.assertEqual(GateVisit.objects.count(), 1)
        self.assertEqual(GateAudit.objects.count(), 0)

    def test_report_rejects_invalid_dates_filters_and_pagination(self):
        for params in [{'from_date': 'invalid'}, {'from_date': '2026-12-08'}, {'page': 0}, {'page_size': 501}, {'basis': 'bad'}, {'status': 'bad'}]:
            self.assertEqual(self.report(**params).status_code, 400, params)
