import { z } from "zod";

export interface DockerContainerSummary {
  id: string;
  name: string;
  image: string;
  labels: Record<string, string>;
}

export interface DockerContainerInspection {
  id: string;
  name: string;
  running: boolean;
  health: "healthy" | "unhealthy" | "starting" | "none";
  labels: Record<string, string>;
}

export const dockerVersionSchema = z.object({
  Platform: z.object({
    Name: z.string().min(1),
  }),
});

export const dockerPsLineSchema = z.object({
  ID: z.string().min(1),
  Names: z.string().min(1),
  Image: z.string(),
  Labels: z.string(),
});

export const dockerInspectSchema = z
  .array(
    z.object({
      Id: z.string().min(1),
      Name: z.string().min(1),
      Config: z.object({
        Labels: z.record(z.string(), z.string()).nullish(),
      }),
      State: z.object({
        Running: z.boolean(),
        Health: z
          .object({
            Status: z.enum(["healthy", "unhealthy", "starting"]),
          })
          .optional(),
      }),
    }),
  )
  .length(1);
