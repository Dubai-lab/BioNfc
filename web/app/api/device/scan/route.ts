import { authenticateDevice } from "@/lib/device/auth";
import { guard, readBody, reply } from "@/lib/device/http";
import { scanSchema } from "@/lib/device/schemas";
import { handleScan } from "@/lib/device/service";

/** POST /api/device/scan — a card tap or fingerprint, decided by the rules engine. */
export async function POST(req: Request) {
  return guard(async () => {
    const ctx = await authenticateDevice(req);
    const body = await readBody(req, scanSchema);
    return reply(await handleScan(ctx, body), ctx.now);
  });
}
