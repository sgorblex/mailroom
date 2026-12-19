import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { build, defineConfig, loadEnv, type Plugin, type PluginOption, type Rolldown } from "vite";

/** Missing, empty, or whitespace-only values are treated as unset (defaults apply). */
function trimmedNonEmptyEnv(env: Record<string, string>, key: string): string | undefined {
  const value = env[key];
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function portFromEnv(env: Record<string, string>, key: string, fallback: number): number {
  const parsed = Number.parseInt(trimmedNonEmptyEnv(env, key) ?? "", 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

function gitValue(args: string): string {
  try {
    return execSync(`git ${args}`, {
      cwd: path.resolve(import.meta.dirname, ".."),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

/**
 * Code the SPA's CSP (`script-src 'self'`, no `unsafe-eval`) would refuse to run. Zod's probe,
 * `Function("")` in a try, is not matched: it is how Zod finds out it must not compile.
 */
const EVAL = /\beval\s*\(|\bnew\s+Function\s*\(/;

/** Fails the build on a chunk that evaluates strings, so a dependency that does is found here. */
function noEval(): Plugin {
  return {
    name: "mailroom-no-eval",
    apply: "build",
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type !== "chunk") {
          continue;
        }
        const found = EVAL.exec(output.code);
        if (found !== null) {
          const near = output.code.slice(Math.max(0, found.index - 60), found.index + 60);
          this.error(`${output.fileName} evaluates strings, which the CSP refuses: …${near}…`);
        }
      }
    },
  };
}

const SERVICE_WORKER_ENTRY = path.resolve(import.meta.dirname, "src/sw/sw.ts");

/** The service worker as one classic script (an IIFE: a module worker is not registered
 * everywhere), bundled with its imports, the locales' strings included; refused if it evaluates
 * strings, as the app's chunks are. */
async function bundleServiceWorker(minify: boolean, shell: Shell): Promise<string> {
  const built = await build({
    configFile: false,
    logLevel: "warn",
    publicDir: false,
    define: { __MAILROOM_SHELL__: JSON.stringify(shell) },
    resolve: { alias: { "@": path.resolve(import.meta.dirname, "./src") } },
    build: {
      write: false,
      minify,
      sourcemap: false,
      copyPublicDir: false,
      lib: { entry: SERVICE_WORKER_ENTRY, formats: ["iife"], name: "mailroomServiceWorker" },
      rolldownOptions: { checks: { bundlerTimings: false } },
    },
  });
  const outputs = (Array.isArray(built) ? built : [built]) as Rolldown.RolldownOutput[];
  const chunk = outputs.flatMap((output) => output.output).find((each) => each.type === "chunk");
  if (chunk?.type !== "chunk") {
    throw new Error("The service worker built to no script.");
  }
  const found = EVAL.exec(chunk.code);
  if (found !== null) {
    throw new Error("The service worker evaluates strings, which the CSP refuses.");
  }
  return chunk.code;
}

/** The files the service worker keeps so that the app opens offline (`src/sw/shell.ts`). */
interface Shell {
  version: string;
  files: string[];
}

/** The public folder's files the app's pages and notifications use, served under these names on
 * every instance (nginx picks staging's manifest and icons for them). */
const PUBLIC_SHELL = [
  "/manifest.webmanifest",
  "/icon.svg",
  "/apple-touch-icon.png",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-512.png",
  "/icon-staging-192.png",
  "/badge-96.png",
];

/** Every file of the build but the worker itself and source maps, with the public ones; named
 * after their list, which the hashed names make change with their contents. */
function shellOf(bundle: Rolldown.OutputBundle): Shell {
  const built = Object.keys(bundle)
    .filter((name) => name !== "sw.js" && !name.endsWith(".map"))
    .map((name) => `/${name}`);
  const files = [...new Set([...built, ...PUBLIC_SHELL])].sort();
  const version = createHash("sha256").update(files.join("\n")).digest("hex").slice(0, 16);
  return { version, files };
}

/** Development keeps nothing: Vite's own reloads stay as they are. */
const NO_SHELL: Shell = { version: "dev", files: [] };

/**
 * `/sw.js`, the service worker, at the origin's root so that it may control all of it, under a
 * name that never changes (the browser checks it for updates, which nginx serves `no-cache`): a
 * file of the build's, and a route of the dev server's bundled afresh on each request.
 */
function serviceWorker(): Plugin {
  return {
    name: "mailroom-service-worker",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url?.split("?")[0] !== "/sw.js") {
          next();
          return;
        }
        bundleServiceWorker(false, NO_SHELL).then(
          (code) => {
            response.setHeader("Content-Type", "text/javascript; charset=utf-8");
            response.setHeader("Cache-Control", "no-cache");
            response.end(code);
          },
          (error: unknown) => {
            next(error);
          },
        );
      });
    },
    // After the other plugins', so that index.html and every asset are in the bundle it lists.
    generateBundle: {
      order: "post",
      async handler(_options, bundle) {
        if (this.environment.config.build.ssr) {
          return;
        }
        const source = await bundleServiceWorker(true, shellOf(bundle));
        this.emitFile({ type: "asset", fileName: "sw.js", source });
      },
    },
  };
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const isTest = mode === "test";
  const env = loadEnv(mode, path.resolve(import.meta.dirname), "VITE_");
  // The repository root's `.env` and mise's [env] carry the dev ports, shared with dev-api.
  const rootEnv = {
    ...(process.env as Record<string, string>),
    ...loadEnv(mode, path.resolve(import.meta.dirname, ".."), ""),
  };
  const bindHostRaw = trimmedNonEmptyEnv(rootEnv, "MAILROOM_API_HOST") ?? "127.0.0.1";
  const bindHost = bindHostRaw === "0.0.0.0" ? true : bindHostRaw;
  const apiHost = bindHostRaw === "0.0.0.0" ? "127.0.0.1" : bindHostRaw;
  const apiPort = portFromEnv(rootEnv, "MAILROOM_API_PORT", 8100);
  const vitePort = portFromEnv(rootEnv, "MAILROOM_VITE_PORT", 5180);
  const apiTarget = `http://${apiHost}:${String(apiPort)}`;

  const webPackage = JSON.parse(
    readFileSync(path.resolve(import.meta.dirname, "package.json"), "utf8"),
  ) as { version?: string };
  const appSemver = (webPackage.version ?? "0.0.0").trim() || "0.0.0";

  const gitSha =
    trimmedNonEmptyEnv(env, "VITE_GIT_SHA") ?? (isTest ? "" : gitValue("rev-parse HEAD"));
  const gitBranch =
    trimmedNonEmptyEnv(env, "VITE_GIT_BRANCH") ??
    (isTest ? "" : gitValue("rev-parse --abbrev-ref HEAD"));
  const deployEnvRaw = (env["VITE_MAILROOM_DEPLOY_ENV"] ?? "").trim().toLowerCase();
  const deployEnv = ["staging", "development", "production"].includes(deployEnvRaw)
    ? deployEnvRaw
    : "";

  // React Compiler memoises components and hooks at build time, where it can.
  const plugins: PluginOption[] = [react(), babel({ presets: [reactCompilerPreset()] }), noEval()];
  if (!isTest) {
    plugins.push(tailwindcss(), serviceWorker());
  }

  return {
    define: {
      "import.meta.env.VITE_APP_SEMVER": JSON.stringify(appSemver),
      "import.meta.env.VITE_GIT_SHA": JSON.stringify(gitSha),
      "import.meta.env.VITE_GIT_BRANCH": JSON.stringify(gitBranch),
      "import.meta.env.VITE_MAILROOM_DEPLOY_ENV": JSON.stringify(deployEnv),
    },
    plugins,
    build: {
      // React Compiler runs in Babel, which takes most of the build: expected, not worth a warning.
      rolldownOptions: { checks: { bundlerTimings: false } },
    },
    resolve: {
      alias: {
        "@": path.resolve(import.meta.dirname, "./src"),
      },
    },
    server: {
      host: bindHost,
      port: vitePort,
      strictPort: true,
      proxy: {
        "/api": {
          target: apiTarget,
          changeOrigin: true,
        },
        // The MCP server and the built-in OAuth server, as the web container's nginx routes them.
        // The browser's Host is kept: /mcp answers only MAILROOM_PUBLIC_URL's host.
        "^/mcp(?:\\?.*)?$": { target: apiTarget },
        "/oauth/": { target: apiTarget },
        // OpenID discovery too: a client probes it for the OAuth server, and the API's 404 is the
        // answer, not the SPA.
        "^/\\.well-known/(?:oauth-|openid-configuration)": { target: apiTarget },
      },
    },
  };
});
