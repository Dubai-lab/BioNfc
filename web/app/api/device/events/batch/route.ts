import { authenticateDevice } from "@/lib/device/auth";
import { guard, readBody, reply } from "@/lib/device/http";
import { batchSchema } from "@/lib/device/schemas";
import { handleBatch } from "@/lib/device/service";

export const maxDuration = 60;

/** POST /api/device/events/batch — offline queue from the SD card, re-checked by the rules engine. */
export async function POST(req: Request) {
  return guard(async () => {
    const ctx = await authenticateDevice(req);
    const { events } = await readBody(req, batchSchema);
    return reply(await handleBatch(ctx, events), ctx.now);
  });
}
