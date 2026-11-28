const SKIP_PATTERNS = [
  /(^|\/)package-lock\.json$/,
  /(^|\/)yarn\.lock$/,
  /(^|\/)pnpm-lock\.yaml$/,
  /(^|\/)poetry\.lock$/,
  /(^|\/)Cargo\.lock$/,
  /(^|\/)go\.sum$/,
  /\.min\.(js|css)$/,
  /\.(png|jpe?g|gif|svg|ico|webp|pdf|zip|gz|woff2?|ttf|eot|mp4|mp3)$/i,
  /(^|\/)(dist|build|vendor|node_modules)\//
];

const shouldSkip = (filename) => SKIP_PATTERNS.some((re) => re.test(filename));

const buildDiff = (files, { maxChars, maxFiles }) => {
  const included = [];
  const skipped = [];
  let text = '';
  let truncated = false;

  for (const file of files) {
    if (shouldSkip(file.filename) || !file.patch) {
      skipped.push(file.filename);
      continue;
    }
    if (included.length >= maxFiles) {
      skipped.push(file.filename);
      truncated = true;
      continue;
    }
    const block = `--- ${file.filename} (${file.status}, +${file.additions}/-${file.deletions})\n${file.patch}\n\n`;
    if (text.length + block.length > maxChars) {
      const room = maxChars - text.length;
      if (room > 200) {
        text += `${block.slice(0, room)}\n[diff truncated]\n`;
        included.push(file.filename);
      } else {
        skipped.push(file.filename);
      }
      truncated = true;
      continue;
    }
    text += block;
    included.push(file.filename);
  }

  return {
    text,
    included,
    skipped,
    truncated,
    additions: files.reduce((sum, f) => sum + (f.additions || 0), 0),
    deletions: files.reduce((sum, f) => sum + (f.deletions || 0), 0)
  };
};

module.exports = { buildDiff, shouldSkip };
