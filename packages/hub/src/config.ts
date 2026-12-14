import { z } from "zod";

const environmentSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("production"),
  HUB_HOST: z.string().min(1),
  PORT: z.coerce.number().int().min(0).max(65535).default(8080),
  METRICS_PORT: z.coerce.number().int().min(0).max(65535).default(9100),
  DATABASE_URL: z.string().url(),
  SESSION_SECRET: z.string().min(1),
  TOTP_ENC_KEY: z.string().min(1),
  INTERNAL_TOKEN: z.string().min(1),
  LIVEKIT_API_KEY: z.string().min(1),
  LIVEKIT_API_SECRET: z.string().min(1),
  // URL of the voice-gateway service, e.g. http://voice-gateway:8090.
  // Optional: voice calls are unavailable when it is not configured.
  VOICE_GATEWAY_URL: z.string().url().optional(),
});

export type HubConfig = z.infer<typeof environmentSchema>;

export function parseConfig(env: NodeJS.ProcessEnv): HubConfig {
  return environmentSchema.parse(env);
}
