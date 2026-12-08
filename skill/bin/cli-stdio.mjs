export function handleClosedPipes() {
  function onError(error) {
    if (error.code === "EPIPE") process.exit(0);
    throw error;
  }
  process.stdout.on("error", onError);
  process.stderr.on("error", onError);
}
