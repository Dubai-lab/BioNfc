import { authenticateDevice } from "@/lib/device/auth";
import { guard, readBody, reply } from "@/lib/device/http";
import { verifySchema } from "@/lib/device/schemas";
import { handleVerify } from "@/lib/device/service";

/** POST /api/device/verify — fingerprint result after VERIFY_REQUIRED. */
export async function POST(req: Request) {
  return guard(async () => {
    const ctx = await authenticateDevice(req);
    const body = await readBody(req, verifySchema);
    return reply(await handleVerify(ctx, body), ctx.now);
  });
}
