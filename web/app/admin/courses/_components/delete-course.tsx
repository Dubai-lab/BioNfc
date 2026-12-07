"use client";

import { useRouter } from "next/navigation";
import { ConfirmButton } from "@/components/confirm-button";
import { runAction } from "@/lib/client/run-action";
import { deleteCourse } from "../actions";

export function DeleteCourse({ id, label }: { id: string; label: string }) {
  const router = useRouter();
  return (
    <ConfirmButton
      variant="ghost"
      title={`Delete ${label}?`}
      description={<p>Only possible before any class has taken place. Its timetable slots, enrollments and settings are removed too. For a course with history, untick &quot;Active&quot; instead.</p>}
      confirmLabel="Delete course"
      destructive
      onConfirm={async () => {
        const ok = await runAction(() => deleteCourse(id));
        if (ok) router.replace("/admin/courses");
        return ok;
      }}
    >
      Delete course
    </ConfirmButton>
  );
}
