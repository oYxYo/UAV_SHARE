const fs = require('fs/promises');
const path = require('path');

async function main() {
  const serverDir = path.resolve(__dirname, '..');
  const repoDir = path.resolve(serverDir, '..');
  const clientDistDir = path.join(repoDir, 'client', 'dist');
  const publicDir = path.join(serverDir, 'public');

  try {
    await fs.access(clientDistDir);
  } catch {
    throw new Error(`client dist not found: ${clientDistDir}`);
  }

  await fs.rm(publicDir, { recursive: true, force: true });
  await fs.mkdir(publicDir, { recursive: true });
  await fs.cp(clientDistDir, publicDir, { recursive: true });

  console.log(`Synced client build to ${publicDir}`);
}

main().catch((err) => {
  console.error('Failed to sync client build:', err.message || err);
  process.exit(1);
});
