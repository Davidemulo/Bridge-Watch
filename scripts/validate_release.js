const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const errors = [];
const warnings = [];

function addError(message, context = {}) {
  errors.push({ message, context });
}

function addWarning(message, context = {}) {
  warnings.push({ message, context });
}

function readJson(filePath) {
  const raw = fs.readFileSync(filePath, "utf8");
  return JSON.parse(raw);
}

function getEventPayload() {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath || !fs.existsSync(eventPath)) {
    return null;
  }
  try {
    return readJson(eventPath);
  } catch (error) {
    addWarning(`Unable to parse event payload: ${error.message}`);
    return null;
  }
}

function resolveReleaseTag(eventPayload) {
  if (process.env.RELEASE_TAG) {
    return process.env.RELEASE_TAG.trim();
  }

  if (eventPayload && eventPayload.release && eventPayload.release.tag_name) {
    return eventPayload.release.tag_name;
  }

  const ref = process.env.GITHUB_REF || "";
  if (ref.startsWith("refs/tags/")) {
    return ref.replace("refs/tags/", "");
  }

  return null;
}

function normalizeVersion(tag) {
  if (!tag) {
    return null;
  }
  return tag.startsWith("v") ? tag.slice(1) : tag;
}

function validateVersionMatch(tag) {
  const normalized = normalizeVersion(tag);
  const versionFiles = [
    "package.json",
    "backend/package.json",
    "frontend/package.json",
    "sdk/package.json",
  ];

  const mismatches = [];

  versionFiles.forEach((filePath) => {
    if (!fs.existsSync(filePath)) {
      return;
    }
    const pkg = readJson(filePath);
    if (pkg.version && pkg.version !== normalized) {
      mismatches.push(`${filePath}=${pkg.version}`);
    }
  });

  if (mismatches.length > 0) {
    addError(
      `Version mismatch: tag ${tag} does not match package versions.`,
      { mismatches }
    );
  }
}

function getRepo() {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo || !repo.includes("/")) {
    addError("GITHUB_REPOSITORY is not set or invalid.");
    return null;
  }
  const [owner, name] = repo.split("/");
  return { owner, name };
}

async function fetchJson(url, token) {
  const response = await fetch(url, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: token ? `Bearer ${token}` : undefined,
    },
  });

  if (!response.ok) {
    throw new Error(`GitHub API error ${response.status}: ${await response.text()}`);
  }

  return response.json();
}

async function downloadFile(url, token, destinationPath) {
  const response = await fetch(url, {
    headers: token
      ? {
          Authorization: `Bearer ${token}`,
        }
      : undefined,
  });

  if (!response.ok) {
    throw new Error(`Download failed ${response.status}: ${url}`);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  fs.writeFileSync(destinationPath, buffer);
}

function parseSha256File(contents) {
  const line = contents.trim().split(/\r?\n/)[0] || "";
  const [hash] = line.split(/\s+/);
  if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) {
    return null;
  }
  return hash.toLowerCase();
}

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  const stream = fs.createReadStream(filePath);
  return new Promise((resolve, reject) => {
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function validateMetadata(metadata, tag, eventPayload) {
  const requiredFields = [
    "version",
    "git_sha",
    "build_ref",
    "build_workflow",
    "build_run_id",
    "build_run_number",
    "build_run_attempt",
    "node_version",
    "rust_version",
  ];

  const missing = requiredFields.filter((field) => !metadata[field]);
  if (missing.length > 0) {
    addError(`Build metadata missing fields: ${missing.join(", ")}`, { missing });
  }

  if (metadata.version && metadata.version !== tag) {
    addError(`Build metadata version ${metadata.version} does not match tag ${tag}`);
  }

  const expectedRef = `refs/tags/${tag}`;
  if (metadata.build_ref && metadata.build_ref !== expectedRef) {
    addError(`Build metadata ref ${metadata.build_ref} does not match ${expectedRef}`);
  }

  if (metadata.git_sha && !/^[a-f0-9]{40}$/i.test(metadata.git_sha)) {
    addError("Build metadata git_sha is not a full commit SHA.");
  }

  if (eventPayload && eventPayload.release && eventPayload.release.target_commitish) {
    const target = eventPayload.release.target_commitish;
    if (/^[a-f0-9]{40}$/i.test(target) && metadata.git_sha !== target) {
      addError(`Build metadata git_sha ${metadata.git_sha} does not match release target ${target}`);
    }
  }
}

async function validateSignature(signaturePath, artifactPath) {
  const publicKey = process.env.RELEASE_GPG_PUBLIC_KEY;
  if (!publicKey) {
    addWarning("Signature found, but RELEASE_GPG_PUBLIC_KEY is not set; skipping verification.");
    return;
  }

  const keyFile = path.join(path.dirname(signaturePath), "release-public.key");
  fs.writeFileSync(keyFile, publicKey);

  try {
    require("child_process").execSync(`gpg --import "${keyFile}"`, {
      stdio: "ignore",
    });
  } catch (error) {
    addError(`Failed to import GPG public key: ${error.message}`);
    return;
  }

  try {
    require("child_process").execSync(
      `gpg --verify "${signaturePath}" "${artifactPath}"`,
      { stdio: "ignore" }
    );
  } catch (error) {
    addError(`Signature verification failed: ${error.message}`);
  }
}

async function main() {
  const eventPayload = getEventPayload();
  const tag = resolveReleaseTag(eventPayload);

  if (!tag) {
    addError("Unable to resolve release tag. Provide RELEASE_TAG or run on a tag/release event.");
    throw new Error("Tag resolution failed");
  }

  validateVersionMatch(tag);

  const repo = getRepo();
  if (!repo) {
    throw new Error("Missing repository info");
  }

  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    addError("GITHUB_TOKEN is required to download release assets.");
    throw new Error("Missing token");
  }

  let releaseAssets = null;

  if (eventPayload && eventPayload.release && eventPayload.release.assets) {
    releaseAssets = eventPayload.release.assets;
  } else {
    const releaseUrl = `https://api.github.com/repos/${repo.owner}/${repo.name}/releases/tags/${tag}`;
    const release = await fetchJson(releaseUrl, token);
    releaseAssets = release.assets || [];
  }

  const expectedArchive = `soroban-contracts-${tag}.tar.gz`;
  const expectedChecksum = `${expectedArchive}.sha256`;
  const expectedMetadata = `build-metadata-${tag}.json`;

  const assetIndex = new Map(releaseAssets.map((asset) => [asset.name, asset]));

  if (!assetIndex.has(expectedArchive)) {
    addError(`Missing release asset: ${expectedArchive}`);
  }
  if (!assetIndex.has(expectedChecksum)) {
    addError(`Missing release asset: ${expectedChecksum}`);
  }
  if (!assetIndex.has(expectedMetadata)) {
    addError(`Missing release asset: ${expectedMetadata}`);
  }

  const signatureAsset = releaseAssets.find((asset) =>
    asset.name.startsWith(expectedArchive) && /\.(sig|asc)$/i.test(asset.name)
  );

  if (errors.length > 0) {
    throw new Error("Required assets missing");
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "release-validate-"));

  const archivePath = path.join(workDir, expectedArchive);
  const checksumPath = path.join(workDir, expectedChecksum);
  const metadataPath = path.join(workDir, expectedMetadata);

  await downloadFile(assetIndex.get(expectedArchive).browser_download_url, token, archivePath);
  await downloadFile(assetIndex.get(expectedChecksum).browser_download_url, token, checksumPath);
  await downloadFile(assetIndex.get(expectedMetadata).browser_download_url, token, metadataPath);

  if (signatureAsset) {
    const signaturePath = path.join(workDir, signatureAsset.name);
    await downloadFile(signatureAsset.browser_download_url, token, signaturePath);
    await validateSignature(signaturePath, archivePath);
  }

  const checksumContents = fs.readFileSync(checksumPath, "utf8");
  const expectedHash = parseSha256File(checksumContents);

  if (!expectedHash) {
    addError("Checksum file format is invalid.");
  } else {
    const actualHash = await sha256File(archivePath);
    if (actualHash !== expectedHash) {
      addError(`Checksum mismatch: expected ${expectedHash}, got ${actualHash}`);
    }
  }

  const metadata = readJson(metadataPath);
  validateMetadata(metadata, tag, eventPayload);

  if (warnings.length > 0) {
    console.log("\n--- Warnings ---");
    warnings.forEach(({ message, context }) => {
      console.log(`- ${message}`);
      if (Object.keys(context).length > 0) {
        console.log(JSON.stringify(context, null, 2));
      }
    });
  }

  if (errors.length > 0) {
    console.error("\n--- Errors ---");
    errors.forEach(({ message, context }) => {
      console.error(`- ${message}`);
      if (Object.keys(context).length > 0) {
        console.error(JSON.stringify(context, null, 2));
      }
    });
    process.exitCode = 1;
  } else {
    console.log("\n✅ Release artifact validation passed.");
  }
}

main().catch((error) => {
  console.error(error.message || error);
  if (errors.length > 0) {
    console.error("Errors:");
    errors.forEach((message) => console.error(`- ${message}`));
  }
  process.exit(1);
});
