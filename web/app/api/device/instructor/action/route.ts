import { authenticateDevice } from "@/lib/device/auth";
import { guard, readBody, reply } from "@/lib/device/http";
import { instructorActionSchema } from "@/lib/device/schemas";
import { handleInstructorAction } from "@/lib/device/service";

/** POST /api/device/instructor/action — "*" menu: set_checkout, high_security, close. */
export async function POST(req: Request) {
  return guard(async () => {
    const ctx = await authenticateDevice(req);
    const body = await readBody(req, instructorActionSchema);
    return reply(await handleInstructorAction(ctx, body), ctx.now);
  });
}
