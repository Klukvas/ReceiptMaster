import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import yaml from "js-yaml";
import { Results } from "./support/runner.mjs";
const read = (path) =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

// A client build into a throwaway directory (cache included), so the check never touches
// dist/ or node_modules/. Returns every emitted text file and the asset names.
const buildIntoTempDir = async () => {
  const outDir = mkdtempSync(join(tmpdir(), "rm-infra-audit-"));
  try {
    await build({
      root: fileURLToPath(new URL("../", import.meta.url)),
      logLevel: "silent",
      cacheDir: join(outDir, ".vite-cache"),
      build: { outDir: join(outDir, "dist"), emptyOutDir: true },
    });
    const dist = join(outDir, "dist");
    const assets = readdirSync(join(dist, "assets"));
    const text = (name) => readFileSync(join(dist, "assets", name), "utf8");
    return {
      html: readFileSync(join(dist, "index.html"), "utf8"),
      css: assets.filter((name) => name.endsWith(".css")).map(text).join("\n"),
      js: assets.filter((name) => name.endsWith(".js")).map(text).join("\n"),
      assets,
    };
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
};
export const run = async () => {
  const results = new Results("production configuration");
  const ico = readFileSync(new URL("../public/favicon.ico", import.meta.url));
  results.check(
    "page links to a three-size ICO",
    ico.subarray(0, 4).equals(Buffer.from([0, 0, 1, 0])) &&
      ico.readUInt16LE(4) === 3 &&
      [16, 32, 48].every(
        (size, index) =>
          ico[6 + index * 16] === size && ico[7 + index * 16] === size,
      ) &&
      read("../index.html").includes(
        '<link rel="icon" href="/favicon.ico" sizes="32x32"',
      ),
  );
  // Lazy-chunk CSS is not linked from prerendered HTML, and the document
  // fixtures serve the first *.css in dist/assets: one entry stylesheet only.
  const toolSources = readdirSync(
    fileURLToPath(new URL("../src/components/tools/", import.meta.url)),
  ).filter((name) => name.endsWith(".tsx"));
  results.check(
    "tool styles ship in the entry stylesheet, not a lazy chunk",
    read("../src/main.tsx").includes("import './components/tools/tools.css'") &&
      toolSources.every(
        (name) =>
          !/import\s+["'][^"']+\.css["']/.test(
            read(`../src/components/tools/${name}`),
          ),
      ),
    toolSources.join(","),
  );
  const workflow = yaml.load(read("../../.github/workflows/ci.yml"));
  const compose = yaml.load(read("../../docker-compose.production.yml"));
  const publisher = workflow.jobs["build-and-deploy"];
  results.check(
    "15: publishing only runs for trusted main pushes",
    publisher.if?.includes("github.event_name == 'push'") &&
      publisher.if?.includes("github.ref == 'refs/heads/main'"),
    String(publisher.if),
  );
  for (const event of [
    { event_name: "pull_request", ref: "refs/pull/1/merge" },
    { event_name: "pull_request", ref: "refs/heads/main" },
    { event_name: "push", ref: "refs/heads/feature" },
    { event_name: "push", ref: "refs/heads/main" },
  ]) {
    const expected =
      event.event_name === "push" && event.ref === "refs/heads/main";
    const permits = (expression) =>
      typeof expression === "string" &&
      Function("github", `return (${expression})`)(event);
    results.check(
      `15: ${event.event_name} ${event.ref} publication/deployment=${expected}`,
      ["build-and-deploy", "deploy-production"].every(
        (job) => permits(workflow.jobs[job].if) === expected,
      ),
      "Event guard mismatch",
    );
  }
  const verificationJobs = Object.entries(workflow.jobs).filter(
    ([name]) => !["build-and-deploy", "deploy-production"].includes(name),
  );
  // No job installs from a private registry any more, so the workflow token
  // needs no `packages` scope: every scope it grants must stay read-only.
  results.check(
    "15: PR verification has a read-only token and no production secrets",
    workflow.permissions.contents === "read" &&
      Object.values(workflow.permissions).every(
        (access) => access === "read",
      ) &&
      verificationJobs.every(([, job]) =>
        [...JSON.stringify(job).matchAll(/secrets\.([A-Z_]+)/g)].every(
          (match) => match[1] === "GITHUB_TOKEN",
        ),
      ),
    "Untrusted verification receives production credentials or write permissions",
  );
  const builds = publisher.steps.filter((step) =>
    step.uses?.startsWith("docker/build-push-action"),
  );
  results.check(
    "15: both images publish the same SHA without latest",
    builds.length === 2 &&
      builds.every(
        (step) =>
          step.with.tags.includes("${{ github.sha }}") &&
          !step.with.tags.includes(":latest"),
      ),
    JSON.stringify(builds.map((step) => step.with.tags)),
  );
  results.check(
    "15: compose requires the same release tag for both images",
    ["frontend", "backend"].every((service) =>
      compose.services[service].image.includes("${IMAGE_TAG:?"),
    ),
    JSON.stringify(
      ["frontend", "backend"].map((service) => compose.services[service].image),
    ),
  );
  const deploymentSteps = workflow.jobs["deploy-production"].steps;
  const deploy = deploymentSteps
    .map((step) => step.with?.script || "")
    .join("\n");
  results.check(
    "15: release preserves production files and checks exact SHA archive",
    deploy.includes("sha256sum --check") &&
      !/git reset|cat > \.env|prune|remove-orphans/.test(deploy),
  );
  const dockerfile = read("../Dockerfile");
  results.check(
    "release marker is built from the immutable SHA",
    dockerfile.includes("ARG RELEASE_SHA=development") &&
      dockerfile.includes("dist/release.json") &&
      builds.some((step) =>
        step.with["build-args"]?.includes("RELEASE_SHA=${{ github.sha }}"),
      ),
  );
  const frontendBuild = builds.find(
    (step) => step.with.context === "./frontend",
  ).with["build-args"];
  results.check(
    "16: the frontend build takes the billing flag and no payment provider settings",
    dockerfile.includes("ARG VITE_BILLING_ENABLED=false") &&
      frontendBuild.includes("VITE_BILLING_ENABLED=") &&
      !/CREEM/.test(dockerfile + frontendBuild),
    "Unexpected frontend billing build settings",
  );
  // Dependencies come from the public registry only, so the build takes no
  // package token at all (no build arg, secret mount or .npmrc).
  results.check(
    "16: build context excludes local env files and the image build takes no package token",
    read("../.dockerignore").includes(".env.*") &&
      !/github_token|\.npmrc/i.test(dockerfile),
    "Environment or package credentials can enter an image layer",
  );
  const backendEnv = compose.services.backend.environment.join("\n");
  results.check(
    "16: production backend receives all Creem settings",
    [
      "CREEM_API_KEY",
      "CREEM_WEBHOOK_SECRET",
      "CREEM_PRO_PRODUCT_ID",
      "CREEM_BUSINESS_PRODUCT_ID",
      "CREEM_ENVIRONMENT",
      "FRONTEND_URL",
    ].every((key) => backendEnv.includes(`${key}=`)),
    "Missing backend/deployment settings",
  );
  const nginx = read("../nginx.conf");
  results.check(
    "general referrers are origin-only across sites and edge CSP hosts are documented",
    nginx.includes('add_header Referrer-Policy "strict-origin-when-cross-origin" always;') &&
      !nginx.includes("no-referrer-when-downgrade") &&
      !/^\s*add_header\s+Content-Security-Policy\s/im.test(nginx) &&
      nginx.includes("script-src https://static.cloudflareinsights.com") &&
      nginx.includes("connect-src https://cloudflareinsights.com https://*.ingest.de.sentry.io"),
    "Check the general referrer policy and edge CSP comment",
  );
  const share = nginx.match(/location \^~ \/r\/\s*\{([^}]*)\}/)?.[1] ?? "";
  results.check(
    "share links suppress referrers and indexing",
    share.includes('add_header Referrer-Policy "no-referrer" always;') &&
      share.includes('add_header X-Robots-Tag "noindex, nofollow" always;'),
    share,
  );
  results.check(
    "16: unprefixed signed webhook goes straight to backend",
    /location = \/creem\/webhook\s*\{[^}]*proxy_pass http:\/\/api_backend;/s.test(
      nginx,
    ),
    "Missing exact webhook route",
  );
  results.check(
    "17: Socket.IO has upgraded and polling transport proxy",
    /location \^~ \/socket.io\/\s*\{[^}]*proxy_pass http:\/\/api_backend;[^}]*Upgrade \$http_upgrade;[^}]*Connection \$connection_upgrade;/s.test(
      nginx,
    ),
    "Missing transport proxy",
  );
  // The blog is prerendered by the second half of the build script. An image built with a
  // bare `vite build`, or a proxy that never looks for <path>/index.html, would ship it as an
  // empty shell again without any error.
  results.check(
    "prerendered pages are built into the image and served at their URLs",
    JSON.parse(read("../package.json")).scripts.build.includes(
      "node prerender.mjs",
    ) &&
      dockerfile.includes("yarn build") &&
      /location = \/\s*\{\s*try_files \/landing\.html \/index\.html;/s.test(
        nginx,
      ) &&
      /location \^~ \/blog\/\s*\{\s*try_files \$uri \$uri\/index\.html =404;/s.test(
        nginx,
      ) &&
      /location \/\s*\{[^}]*try_files \$uri \$uri\/index\.html \/index\.html;/s.test(
        nginx,
      ),
    "Prerender step or its nginx lookup is missing",
  );
  results.check(
    "1.8: woff2 fonts get the long-lived static cache rule",
    /location ~\* \\\.\([^)]*\bwoff2\b[^)]*\)\$\s*\{\s*expires 1y;\s*add_header Cache-Control "public, immutable";/.test(
      nginx,
    ),
    "Missing woff2 in the static asset cache rule",
  );
  results.check(
    "1.8: index.html loads no Google Fonts and preloads the self-hosted cyrillic Manrope",
    !/googleapis|gstatic/.test(read("../index.html")) &&
      read("../index.html").includes(
        '<link rel="preload" href="/src/assets/fonts/manrope-cyrillic-wght-normal.woff2" as="font" type="font/woff2" crossorigin />',
      ) &&
      read("../src/main.tsx").includes("import './styles/fonts.css'"),
  );
  const built = await buildIntoTempDir();
  const preload = built.html.match(
    /<link rel="preload" href="\/assets\/(manrope-cyrillic-wght-normal-[\w-]+\.woff2)" as="font" type="font\/woff2" crossorigin/,
  )?.[1];
  results.check(
    "1.8: the build has no Google font hosts and the preload is the file the CSS uses",
    ![built.html, built.css, built.js].some((text) => /googleapis|gstatic/.test(text)) &&
      Boolean(preload) &&
      built.assets.includes(preload) &&
      built.css.includes(`/assets/${preload}`) &&
      built.assets.filter((name) => name.endsWith(".woff2")).length === 6,
    JSON.stringify({ preload, fonts: built.assets.filter((name) => name.endsWith(".woff2")) }),
  );
  return results;
};
