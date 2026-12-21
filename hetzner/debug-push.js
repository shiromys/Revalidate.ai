require('dotenv').config();
const { Redis } = require('@upstash/redis');

const redis = new Redis({
  url: process.env.UPSTASH_REDIS_REST_URL,
  token: process.env.UPSTASH_REDIS_REST_TOKEN,
});

async function pushTest() {
  const testJob = { id: "DEBUG_TEST_123", email: "test@gmail.com" };
  await redis.lpush('tasks', JSON.stringify(testJob));
  console.log("🚀 Manually pushed a test job into 'tasks' queue!");
  process.exit();
}

pushTest();
