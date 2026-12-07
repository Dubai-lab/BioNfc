import { authenticateDevice } from "@/lib/device/auth";
import { buildConfig } from "@/lib/device/config";
import { guard, reply } from "@/lib/device/http";

export async function GET(req: Request) {
  return guard(async () => {
    const ctx = await authenticateDevice(req);
    return reply(await buildConfig(ctx), ctx.now);
  });
}
