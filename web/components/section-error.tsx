"use client";

import { useEffect } from "react";
import { Button } from "@/components/ui/button";

/** Shared body for error.tsx boundaries: never a blank screen. */
export function SectionError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <div className="mx-auto max-w-md py-20 text-center">
      <h2 className="font-serif text-2xl font-semibold">This page didn&rsquo;t load</h2>
      <p className="mt-2 text-sm text-muted-foreground">
        Something went wrong while fetching data. Your session is fine &mdash; try again, and if it keeps happening,
        check your connection.
      </p>
      {error.digest && <p className="mt-3 font-mono text-xs text-muted-foreground">ref {error.digest}</p>}
      <Button onClick={reset} className="mt-6" size="lg">Try again</Button>
    </div>
  );
}
