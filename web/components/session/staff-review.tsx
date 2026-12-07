"use client";

import { ReviewDialog } from "@/components/review-dialog";
import { reviewProxyAction } from "@/app/_actions/session";

export function StaffReview(props: { recordId: string; student: string; when: string; current: "pending" | "confirmed" | "cleared" }) {
  return <ReviewDialog student={props.student} when={props.when} current={props.current} review={(input) => reviewProxyAction(props.recordId, input)} />;
}
