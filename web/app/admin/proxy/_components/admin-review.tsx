"use client";

import { ReviewDialog } from "./review-dialog";
import { reviewProxy } from "../actions";

export function AdminReview(props: { recordId: string; student: string; when: string; current: "pending" | "confirmed" | "cleared" }) {
  return <ReviewDialog student={props.student} when={props.when} current={props.current} review={(input) => reviewProxy(props.recordId, input)} />;
}
