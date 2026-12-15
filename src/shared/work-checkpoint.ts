import { z } from "zod";

const note = z.string().trim().min(1).max(1200);

export const workCheckpointSchema = z.object({
  objective: note,
  completed: z.array(note).max(12),
  next: z.array(note).max(8),
  issues: z.array(note).max(8),
});

export type WorkCheckpoint = z.infer<typeof workCheckpointSchema> & { updatedAt: string };
