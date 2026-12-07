"use client";

import { Suspense, useEffect } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";

function Inner() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  useEffect(() => {
    if (params.get("password") === "changed") {
      toast.success("Password saved. Use it next time you sign in.");
      router.replace(pathname, { scroll: false });
    }
  }, [params, router, pathname]);
  return null;
}

export function PasswordChangedToast() {
  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}
