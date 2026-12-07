import { authenticateDevice } from "@/lib/device/auth";
import { listCommands } from "@/lib/device/commands";
import { guard, reply } from "@/lib/device/http";

/** GET /api/device/commands — polled every 5 s while idle. */
export async function GET(req: Request) {
  return guard(async () => {
    const ctx = await authenticateDevice(req);
    return reply(await listCommands(ctx), ctx.now);
  });
}
