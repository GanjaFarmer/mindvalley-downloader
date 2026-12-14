export function shouldAutoComplete(statusLower, progress) {
  const progressValue = typeof progress === 'number' ? progress : Number(progress);
  if (!Number.isFinite(progressValue) || progressValue < 100) {
    return false;
  }

  let normalized = typeof statusLower === 'string' ? statusLower : String(statusLower || '');
  normalized = normalized.toLowerCase();

  if (!normalized) {
    return true;
  }

  if (isPrematureStatus(normalized)) {
    return false;
  }

  if (statusLooksCompleted(normalized)) {
    return true;
  }

  return true;
}

export function statusLooksCompleted(statusLower) {
  if (typeof statusLower !== 'string') {
    statusLower = String(statusLower || '');
  }
  statusLower = statusLower.toLowerCase();
  const completionPatterns = [
    /complete|completed|finished/,
    /downloaded/,
    /download complete/,
    /download completed/,
    /ready in browser/,
    /download ready\b/,
    /ready to save/,
    /saved to downloads/,
    /file saved/,
    /ready for download/
  ];
  return completionPatterns.some((pattern) => pattern.test(statusLower));
}

export function isPrematureStatus(statusLower) {
  if (typeof statusLower !== 'string') {
    statusLower = String(statusLower || '');
  }
  statusLower = statusLower.toLowerCase();
  const prematurePatterns = [
    /started in browser/,
    /download started/,
    /processing/,
    /preparing/,
    /initializ/,
    /finaliz/,
    /merg/,
    /mux/,
    /transcod/,
    /converting/,
    /stitch/,
    /assembling/
  ];
  return prematurePatterns.some((pattern) => pattern.test(statusLower));
}
