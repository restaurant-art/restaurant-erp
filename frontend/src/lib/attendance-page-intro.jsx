import React from "react";
import { Camera, MapPin, UserPlus } from "lucide-react";
import "./finance-workspace-design.css";
import "./attendance-workspace-design.css";

const shortcuts = [
  { view: "Face Check In/Out", label: "Take attendance", Icon: Camera },
  { view: "Add Face ID", label: "Add Face ID", Icon: UserPlus },
];

export function AttendancePageIntro({ view, branch, sections, onNavigate }) {
  return <header className="attendance-mobile-header">
    <div className="attendance-title-row">
      <h2>Attendance</h2>
      <span><MapPin size={15} aria-hidden="true" />{branch}</span>
    </div>
    <nav aria-label="Attendance sections">
      {shortcuts.filter((entry) => sections.includes(entry.view)).map(({ view: target, label, Icon }) =>
        <button key={target} type="button" aria-current={view === target ? "page" : undefined} onClick={() => onNavigate(target)}>
          <Icon size={18} aria-hidden="true" />{label}
        </button>)}
    </nav>
  </header>;
}
