import Link from "next/link";
import { Brand } from "@/components/brand";

export default function NotFound() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-6 px-6 text-center">
      <Brand />
      <div>
        <p className="font-mono text-sm text-muted-foreground">404</p>
        <h1 className="mt-2 font-serif text-3xl font-semibold">Nothing here</h1>
        <p className="mt-2 text-sm text-muted-foreground">The page you asked for doesn&rsquo;t exist or has moved.</p>
      </div>
      <Link href="/" className="text-sm font-medium underline underline-offset-4">Go to the home page</Link>
    </div>
  );
}
