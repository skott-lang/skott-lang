import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, opendir, readlink } from "node:fs/promises";
import { join } from "node:path";

/**
 * Canonical manifest hash of a checked-out compiler tree (E02-S07 AC1).
 *
 * One line per file: `<mode> <sha256-of-file-bytes> <path>\n`, paths are
 * repo-relative POSIX paths sorted in byte order, modes normalised to
 * `100644`/`100755` (any execute bit -> 100755) so hosts that report
 * modes differently hash alike. Symlinks are recorded as their target:
 * a symlink to a file contributes that file's bytes and normalised mode;
 * a symlink to a directory or a dangling symlink contributes SHA-256 of
 * the link-target string at mode 100644 and is not walked. `.git` is
 * excluded at any depth. No tar or gzip is involved; the manifest text
 * itself is hashed with SHA-256.
 */

interface ManifestEntry {
  rel: string;
  abs: string;
  entry: string; // the canonical manifest line for this path
}

function hashFile(abs: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(abs);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
    stream.on("error", (error) => {
      console.error(`[compiler-adapter.manifest] reading ${abs} failed`, error);
      reject(error);
    });
  });
}

async function collect(dirAbs: string, relPrefix: string, out: ManifestEntry[]): Promise<void> {
  const dir = await opendir(dirAbs);
  for await (const dirent of dir) {
    if (dirent.name === ".git") continue;
    const rel = relPrefix === "" ? dirent.name : `${relPrefix}/${dirent.name}`;
    const abs = join(dirAbs, dirent.name);
    const st = await lstat(abs);
    if (st.isSymbolicLink()) {
      const target = await readlink(abs);
      let sha: string | null = null;
      let mode = "100644";
      const followedAbs = target.startsWith("/") ? target : join(dirAbs, target);
      try {
        const followed = await lstat(followedAbs);
        if (followed.isFile()) {
          mode = (followed.mode & 0o111) !== 0 ? "100755" : "100644";
          sha = await hashFile(followedAbs);
        }
      } catch {
        sha = null; // dangling target: fall back to the target string bytes
      }
      sha ??= createHash("sha256").update(target, "utf8").digest("hex");
      out.push({ rel, abs, entry: `${mode} ${sha} ${rel}\n` });
    } else if (st.isDirectory()) {
      await collect(abs, rel, out);
    } else if (st.isFile()) {
      const mode = (st.mode & 0o111) !== 0 ? "100755" : "100644";
      const sha = await hashFile(abs);
      out.push({ rel, abs, entry: `${mode} ${sha} ${rel}\n` });
    }
    // Sockets/FIFOs/devices are not checked-out source files: skipped.
  }
}

function byteCompare(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

/** The canonical manifest text for the tree at `treeRoot`, byte-order sorted. */
export async function canonicalManifestText(treeRoot: string): Promise<string> {
  const entries: ManifestEntry[] = [];
  await collect(treeRoot, "", entries);
  entries.sort((x, y) => byteCompare(x.rel, y.rel));
  return entries.map((e) => e.entry).join("");
}

/** SHA-256 hex of the canonical manifest of the tree at `treeRoot`. */
export async function computeCanonicalManifestHash(treeRoot: string): Promise<string> {
  const text = await canonicalManifestText(treeRoot);
  return createHash("sha256").update(text, "utf8").digest("hex");
}
