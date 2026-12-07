import Link from "next/link";
import { Brand } from "@/components/brand";

/** Quiet two-column frame for the sign-in / password pages. */
export function AuthShell({ title, intro, children, aside }: {
  title: string;
  intro?: React.ReactNode;
  children: React.ReactNode;
  aside?: React.ReactNode;
}) {
  return (
    <div className="grid min-h-dvh lg:grid-cols-[1fr_minmax(0,34rem)]">
      <div className="flex flex-col px-5 py-6 sm:px-10">
        <Brand />
        <div className="flex flex-1 items-center">
          <div className="w-full max-w-sm py-12">
            <h1 className="font-serif text-3xl font-semibold tracking-tight">{title}</h1>
            {intro && <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{intro}</p>}
            <div className="mt-8">{children}</div>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          <Link href="/" className="hover:text-foreground">&larr; Back to the home page</Link>
        </p>
      </div>
      <aside className="hidden border-l border-border bg-card lg:flex lg:flex-col lg:justify-end lg:p-12">
        {aside}
      </aside>
    </div>
  );
}
