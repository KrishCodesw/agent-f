import { describe, expect, it } from "vitest";
import {
  DEFAULT_IMAGE_PREFIX,
  ensureEnvValues,
  isLoopbackHost,
  makePassword,
  parseEnvFile,
  randomSecret,
  renderEnvFile,
} from "../src/main.js";
import { renderCaddyfile, renderCompose, renderLivekitConfig } from "../src/templates.js";

describe("cli environment helpers", () => {
  it("parses and renders env files", () => {
    const parsed = parseEnvFile("# comment\nFOO=bar\nEMPTY=\nINVALID LINE\n=no-key\n");
    expect(parsed).toEqual({ FOO: "bar", EMPTY: "" });
    expect(renderEnvFile({ B: "2", A: "1" })).toBe("A=1\nB=2\n");
  });

  it("generates strong, url-safe local secrets and passwords", () => {
    expect(randomSecret(32)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(makePassword().length).toBeGreaterThanOrEqual(20);
    expect(makePassword()).not.toBe(makePassword());
  });

  it("fills new values but keeps the generated admin credentials", () => {
    const password = makePassword();
    const email = "me@example.test";
    const env = ensureEnvValues({ LOCAL_ADMIN_EMAIL: email, LOCAL_ADMIN_PASSWORD: password, HUB_PORT: "9000" }, { version: "1.2.3" });
    expect(env.LOCAL_ADMIN_EMAIL).toBe(email);
    expect(env.LOCAL_ADMIN_PASSWORD).toBe(password);
    expect(env.HUB_PORT).toBe("9000");
    expect(env.AUTH_MODE).toBe("local");
    expect(env.HUB_HOST).toBe("localhost");
    expect(env.IMAGE_PREFIX).toBe(DEFAULT_IMAGE_PREFIX);
    expect(env.IMAGE_TAG).toBe("1.2.3");
    for (const key of ["POSTGRES_PASSWORD", "SESSION_SECRET", "TOTP_ENC_KEY", "INTERNAL_TOKEN", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"]) {
      expect(env[key]).toBeTruthy();
    }
  });

  it("applies explicit port and email overrides", () => {
    const env = ensureEnvValues({}, { version: "0.1.0", email: "owner@example.test", port: 9123 });
    expect(env.LOCAL_ADMIN_EMAIL).toBe("owner@example.test");
    expect(env.HUB_PORT).toBe("9123");
  });

  it("recognizes loopback hosts", () => {
    expect(isLoopbackHost("localhost")).toBe(true);
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("example.com")).toBe(false);
  });
});

describe("cli templates", () => {
  it("binds local ports to loopback and runs each service command", () => {
    const compose = renderCompose({});
    expect(compose).toContain("127.0.0.1:${HUB_PORT}:80");
    expect(compose).toContain("AUTH_MODE: local");
    expect(compose).toContain("dist/packages/connector/src/main.js");
    expect(compose).toContain("dist/packages/voice-gateway/src/main.js");
    expect(compose).toContain("RUNNER_DIR: /etc/agent-hub/agents.d");
    expect(compose).not.toContain("build:");
  });

  it("adds build sections for repository checkouts", () => {
    const compose = renderCompose({ buildContext: "C:/repo" });
    expect(compose).toContain('context: "C:/repo"');
    expect(compose).toContain('EXTRA_NPM: "@opencode/cli@2.4.4"');
    expect(compose).not.toContain("PACKAGE:");
    expect(compose).toContain('dockerfile: "services/stt/Dockerfile"');
    expect(compose).toContain('dockerfile: "services/tts/Dockerfile"');
  });

  it("renders local Caddy and LiveKit configs", () => {
    const caddy = renderCaddyfile();
    expect(caddy).toContain("reverse_proxy hub:8080");
    expect(caddy).toContain("reverse_proxy livekit:7880");
    expect(caddy).toContain("/srv/web");
    const livekit = renderLivekitConfig();
    expect(livekit).toContain("node_ip: 127.0.0.1");
    expect(livekit).toContain("use_external_ip: false");
    // 50000-50059 is reserved by Windows Hyper-V, so local mode uses 51000.
    expect(livekit).toContain("port_range_start: 51000");
    expect(livekit).toContain("port_range_end: 51010");
    expect(renderCompose({})).toContain("127.0.0.1:51000-51010:51000-51010/udp");
  });
});
