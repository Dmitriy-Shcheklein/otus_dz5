const fetch = global.fetch;
const fs = require('fs');

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const limit = Number(process.env.LOAD_LIMIT || 2000);
  const delayMs = Number(process.env.LOAD_DELAY_MS || 100);
  let success = 0;
  let failed = 0;
  let attempts = 0;

  for (let i = 1; i <= limit; i++) {
    attempts += 1;
    const payload = {
      first_name: `Load${i}`,
      last_name: 'Tester',
      birth_date: '1990-01-01',
      city: 'LoadCity'
    };

    let ok = false;
    try {
      const res = await fetch('http://localhost:3000/user/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (res.ok) {
        success += 1;
        ok = true;
      } else {
        failed += 1;
        const txt = await res.text();
        console.error('Request failed', res.status, txt);
      }
    } catch (error) {
      failed += 1;
      console.error('Request error', error.message);
    }

    if (!ok) {
      console.error('Stopping load due to failure');
      break;
    }

    if (delayMs > 0) {
      await sleep(delayMs);
    }
  }

  const result = { attempts, success, failed };
  console.log(JSON.stringify(result));
  fs.writeFileSync('/tmp/load_result.json', JSON.stringify(result));
}

main().catch((error) => {
  console.error('Load script failed:', error);
  process.exit(1);
});
