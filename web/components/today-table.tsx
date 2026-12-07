import { SessionBadge } from "@/components/status-badge";
import { Empty } from "@/components/stat";
import type { TodayClass } from "@/lib/queries/today";
import { fmtTime } from "@/lib/time";

export function TodayTable({ classes, showInstructor }: { classes: TodayClass[]; showInstructor?: boolean }) {
  if (classes.length === 0) return <Empty>No classes on the timetable today.</Empty>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-muted-foreground">
            <th className="px-4 py-2 font-normal">Time</th>
            <th className="px-4 py-2 font-normal">Course</th>
            {showInstructor && <th className="px-4 py-2 font-normal">Instructor</th>}
            <th className="px-4 py-2 font-normal">Room</th>
            <th className="px-4 py-2 font-normal">Status</th>
          </tr>
        </thead>
        <tbody>
          {classes.map((c) => (
            <tr key={c.slotId} className="border-t border-border/70">
              <td className="px-4 py-3 font-mono text-xs whitespace-nowrap nums">
                {fmtTime(c.start)}&ndash;{fmtTime(c.end)}
              </td>
              <td className="px-4 py-3">
                <span className="font-mono text-xs text-muted-foreground">{c.code}</span>{" "}
                <span className="font-medium">{c.name}</span>
              </td>
              {showInstructor && <td className="px-4 py-3 text-muted-foreground">{c.instructor ?? "—"}</td>}
              <td className="px-4 py-3 text-muted-foreground">{c.room ?? "—"}</td>
              <td className="px-4 py-3">
                {c.state === "open" && <SessionBadge state="open">Open since {fmtTime(c.session!.opened_at!)}</SessionBadge>}
                {c.state === "closed" && (
                  <SessionBadge state="closed">
                    Closed {c.session?.closed_at ? fmtTime(c.session.closed_at) : ""}
                    {c.session?.closed_by === "system" ? " (auto)" : ""}
                  </SessionBadge>
                )}
                {c.state === "late" && <SessionBadge state="late">Not opened</SessionBadge>}
                {c.state === "not_started" && <SessionBadge state="not_started">Not started</SessionBadge>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
