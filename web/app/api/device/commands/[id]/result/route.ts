import { z } from "zod";
import { authenticateDevice } from "@/lib/device/auth";
import { completeCommand } from "@/lib/device/commands";
import { DeviceError, guard, readBody, reply } from "@/lib/device/http";
import { commandResultSchema } from "@/lib/device/schemas";

/** POST /api/device/commands/{id}/result — { status: "in_progress" | "done" | "failed", data?, error? } */
export async function POST(req: Request, ctx: RouteContext<"/api/device/commands/[id]/result">) {
  return guard(async () => {
    const device = await authenticateDevice(req);
    const { id } = await ctx.params;
    if (!z.uuid().safeParse(id).success) throw new DeviceError("command_not_found", "No such command for this device", 404);
    const body = await readBody(req, commandResultSchema);
    return reply(await completeCommand(device, id, body), device.now);
  });
}
