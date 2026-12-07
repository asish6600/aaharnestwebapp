const crypto = require("crypto");
const path = require("path");

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PDF_SIG = Buffer.from("%PDF-", "ascii");
const ALLOWED_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);
const ALLOWED_DOC_MIMES = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);
const MAX_DEFAULT_FILE_BYTES = 5 * 1024 * 1024;
const MAX_DOC_FILE_BYTES = 10 * 1024 * 1024;
const MAX_DEFAULT_FILES = 8;

class UploadError extends Error {
  constructor(statusCode, detail) {
    super(detail);
    this.name = "UploadError";
    this.statusCode = statusCode;
    this.detail = detail;
  }
}

function detectImageFormat(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mime: "image/jpeg", ext: ".jpg" };
  }
  if (buf.subarray(0, 8).equals(PNG_SIG)) {
    return { mime: "image/png", ext: ".png" };
  }
  if (buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") {
    return { mime: "image/webp", ext: ".webp" };
  }
  return null;
}

function normalizeClaimedMime(raw) {
  const clean = String(raw || "").split(";")[0].trim().toLowerCase();
  if (clean === "image/jpg") return "image/jpeg";
  return clean;
}

function safeDisplayFilename(rawName) {
  const base = path.basename(String(rawName || "image").replace(/\\/g, "/"));
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120);
  return cleaned && cleaned !== "." && cleaned !== ".." ? cleaned : "image";
}

function safeJoinWithin(rootDir, ...segments) {
  const absRoot = path.resolve(rootDir);
  for (const s of segments) {
    const str = String(s || "");
    if (!str || str === "." || str === ".." || str.includes("/") || str.includes("\\") || str.includes("\0")) {
      throw new UploadError(400, "Invalid path segment.");
    }
  }
  const resolved = path.resolve(absRoot, ...segments);
  if (!resolved.startsWith(absRoot + path.sep)) {
    throw new UploadError(400, "Invalid file storage path.");
  }
  return resolved;
}

function validateImageUpload({ buffer, contentType, originalName, maxFileBytes = MAX_DEFAULT_FILE_BYTES }) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new UploadError(400, "Uploaded image file is empty.");
  }
  if (buffer.length > maxFileBytes) {
    throw new UploadError(413, `Image exceeds maximum size of ${Math.round(maxFileBytes / (1024 * 1024))} MB.`);
  }
  const claimedMime = normalizeClaimedMime(contentType);
  if (!ALLOWED_MIMES.has(claimedMime)) {
    throw new UploadError(400, "Only JPEG, PNG, and WEBP images are allowed.");
  }
  const detected = detectImageFormat(buffer);
  if (!detected || detected.mime !== claimedMime) {
    throw new UploadError(400, "File content does not match a valid JPEG, PNG, or WEBP image.");
  }
  return {
    mime: detected.mime,
    ext: detected.ext,
    size: buffer.length,
    sha256: crypto.createHash("sha256").update(buffer).digest("hex"),
    originalName: safeDisplayFilename(originalName),
  };
}

function detectComplianceDocFormat(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 5) return null;
  if (buf.subarray(0, 5).equals(PDF_SIG)) {
    return { mime: "application/pdf", ext: ".pdf" };
  }
  return detectImageFormat(buf);
}

function validateComplianceDocUpload({ buffer, contentType, originalName, maxFileBytes = MAX_DOC_FILE_BYTES }) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new UploadError(400, "Uploaded document file is empty.");
  }
  if (buffer.length > maxFileBytes) {
    throw new UploadError(413, `Document exceeds maximum size of ${Math.round(maxFileBytes / (1024 * 1024))} MB.`);
  }
  const rawExt = path.extname(String(originalName || "")).toLowerCase();
  const extAllowed = [".pdf", ".png", ".jpg", ".jpeg", ".webp"].includes(rawExt);
  if (!extAllowed) {
    throw new UploadError(400, "Allowed formats: PDF, PNG, JPG, or WEBP.");
  }
  const claimedMime = normalizeClaimedMime(contentType);
  if (claimedMime && !ALLOWED_DOC_MIMES.has(claimedMime)) {
    throw new UploadError(400, "Allowed MIME types: application/pdf, image/png, image/jpeg, image/webp.");
  }
  const detected = detectComplianceDocFormat(buffer);
  if (!detected) {
    throw new UploadError(400, "File signature does not match a valid PDF, JPEG, PNG, or WEBP.");
  }
  const normalizedRawExt = rawExt === ".jpeg" ? ".jpg" : rawExt;
  if (detected.ext !== normalizedRawExt || (claimedMime && detected.mime !== claimedMime)) {
    throw new UploadError(400, "File content does not match its filename extension or type.");
  }
  return {
    mime: detected.mime,
    ext: detected.ext,
    size: buffer.length,
    sha256: crypto.createHash("sha256").update(buffer).digest("hex"),
    originalName: safeDisplayFilename(originalName),
  };
}

function parseMultipartForm(bodyBuffer, contentTypeHeader, { maxFileBytes = MAX_DEFAULT_FILE_BYTES, maxFiles = MAX_DEFAULT_FILES } = {}) {
  const ct = String(contentTypeHeader || "");
  const match = ct.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (!match) {
    throw new UploadError(400, "Missing multipart/form-data boundary.");
  }
  const boundary = match[1] || match[2];
  if (!boundary || !Buffer.isBuffer(bodyBuffer)) {
    throw new UploadError(400, "Invalid multipart upload payload.");
  }

  const delim = Buffer.from(`--${boundary}`);
  const crlfDelim = Buffer.from(`\r\n--${boundary}`);
  const headerSep = Buffer.from("\r\n\r\n");

  const fields = {};
  const files = [];

  let pos = bodyBuffer.indexOf(delim);
  if (pos === -1) {
    throw new UploadError(400, "Malformed multipart body.");
  }

  let partCount = 0;
  while (pos !== -1) {
    pos += delim.length;
    if (bodyBuffer.subarray(pos, pos + 2).equals(Buffer.from("--"))) {
      break;
    }
    if (bodyBuffer.subarray(pos, pos + 2).equals(Buffer.from("\r\n"))) {
      pos += 2;
    } else if (bodyBuffer[pos] === 0x0a) {
      pos += 1;
    }

    partCount += 1;
    if (partCount > 24) {
      throw new UploadError(400, "Too many multipart form parts.");
    }

    const nextIdx = bodyBuffer.indexOf(crlfDelim, pos);
    if (nextIdx === -1) {
      break;
    }

    const partBuf = bodyBuffer.subarray(pos, nextIdx);
    const hdrEnd = partBuf.indexOf(headerSep);
    if (hdrEnd === -1) {
      pos = nextIdx + 2;
      continue;
    }

    const hdrText = partBuf.subarray(0, hdrEnd).toString("utf8");
    const dataBuf = partBuf.subarray(hdrEnd + 4);
    const dispLine = hdrText
      .split(/\r?\n/)
      .find((l) => /^content-disposition:/i.test(l));
    const typeLine = hdrText
      .split(/\r?\n/)
      .find((l) => /^content-type:/i.test(l));

    const nameMatch = dispLine?.match(/\bname="([^"]+)"/i);
    const fileMatch = dispLine?.match(/\bfilename="([^"]*)"/i);
    const fieldName = nameMatch?.[1] || "";

    if (fileMatch) {
      if (files.length >= maxFiles) {
        throw new UploadError(400, `Maximum ${maxFiles} images allowed per upload.`);
      }
      if (dataBuf.length > maxFileBytes) {
        throw new UploadError(413, `Image exceeds maximum size of ${Math.round(maxFileBytes / (1024 * 1024))} MB.`);
      }
      files.push({
        fieldName,
        originalName: fileMatch[1],
        contentType: typeLine ? typeLine.split(":").slice(1).join(":").trim() : "",
        buffer: Buffer.from(dataBuf),
      });
    } else if (fieldName) {
      fields[fieldName] = dataBuf.toString("utf8");
    }

    pos = nextIdx + 2;
  }

  return { fields, files };
}

module.exports = {
  ALLOWED_MIMES,
  ALLOWED_DOC_MIMES,
  MAX_DEFAULT_FILE_BYTES,
  MAX_DOC_FILE_BYTES,
  UploadError,
  detectImageFormat,
  detectComplianceDocFormat,
  safeDisplayFilename,
  safeJoinWithin,
  validateImageUpload,
  validateComplianceDocUpload,
  parseMultipartForm,
};
