import { z } from "zod";

const environmentSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("production"),
  HUB_HOST: z.string().min(1),
  // Local single-user mode. Password-only login is allowed only on loopback.
  // Production must keep the default "totp" mode.
  AUTH_MODE: z.enum(["totp", "local"]).default("totp"),
  LOCAL_ADMIN_EMAIL: z.string().email().optional(),
  LOCAL_ADMIN_PASSWORD: z.string().min(12).optional(),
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

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function parseConfig(env: NodeJS.ProcessEnv): HubConfig {
  const config = environmentSchema.parse(env);
  if (config.AUTH_MODE === "local") {
    if (!LOOPBACK_HOSTS.has(config.HUB_HOST.toLowerCase())) {
      throw new Error("AUTH_MODE=local is allowed only when HUB_HOST is a loopback host (localhost, 127.0.0.1, ::1)");
    }
    if (!config.LOCAL_ADMIN_EMAIL || !config.LOCAL_ADMIN_PASSWORD) {
      throw new Error("AUTH_MODE=local requires LOCAL_ADMIN_EMAIL and LOCAL_ADMIN_PASSWORD");
    }
  }
  return config;
}
