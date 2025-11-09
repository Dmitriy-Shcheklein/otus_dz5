const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');
const helmet = require('helmet');

const app = express();
const PORT = process.env.PORT || 3000;

const STATEMENT_TIMEOUT_MS = Number(process.env.DB_STATEMENT_TIMEOUT || 5000);
const IDLE_TX_TIMEOUT_MS = Number(process.env.DB_IDLE_TX_TIMEOUT || 5000);
const QUERY_TIMEOUT_MS = Number(process.env.DB_QUERY_TIMEOUT || 5000);

// Middleware
app.use(helmet());
app.use(cors());
app.use(express.json());

const MASTER_CONFIG = {
  user: process.env.DB_USER || 'postgres',
  host: process.env.DB_HOST || 'postgres-primary',
  database: process.env.DB_NAME || 'myapp',
  password: process.env.DB_PASSWORD || 'secret123',
  port: Number(process.env.DB_PORT || 5432),
  keepAlive: true,
  max: Number(process.env.DB_POOL_SIZE || 10)
};

const REPLICA_HOSTS = (process.env.DB_REPLICA_HOSTS || 'postgres-replica1,postgres-replica2')
  .split(',')
  .map((h) => h.trim())
  .filter(Boolean);

const masterPool = new Pool(MASTER_CONFIG);

const replicaPools = REPLICA_HOSTS.map((host) =>
  new Pool({
    ...MASTER_CONFIG,
    host,
    max: Number(process.env.DB_REPLICA_POOL_SIZE || 5)
  })
);

function applySessionTimeouts(client) {
  return client
    .query(`SET statement_timeout TO ${STATEMENT_TIMEOUT_MS}`)
    .then(() => client.query(`SET idle_in_transaction_session_timeout TO ${IDLE_TX_TIMEOUT_MS}`))
    .catch((err) => {
      console.error('Failed to apply session timeouts:', err.message);
    });
}

function isTimeoutError(err) {
  return err && (err.code === '57014' || /statement timeout/i.test(err.message));
}

async function runQuery(pool, sql, params = [], { timeoutMs = QUERY_TIMEOUT_MS } = {}) {
  const client = await pool.connect();
  try {
    const queryConfig = {
      text: sql,
      values: params
    };
    if (STATEMENT_TIMEOUT_MS) {
      queryConfig.statement_timeout = STATEMENT_TIMEOUT_MS;
    }
    if (timeoutMs) {
      queryConfig.query_timeout = timeoutMs;
    }
    return await client.query(queryConfig);
  } finally {
    client.release();
  }
}

async function tryQueryWithFallback(sql, params = []) {
  try {
    return await runQuery(masterPool, sql, params);
  } catch (err) {
    if (isTimeoutError(err)) {
      throw err;
    }
    console.error('Master query failed:', err.message);
    for (const pool of replicaPools) {
      try {
        return await runQuery(pool, sql, params);
      } catch (replicaErr) {
        console.error('Replica query failed:', replicaErr.message);
      }
    }
    throw err;
  }
}

masterPool.on('connect', (client) => {
  console.log('Connected to PostgreSQL master');
  applySessionTimeouts(client);
});

masterPool.on('error', (err) => {
  console.error('PostgreSQL master connection error:', err);
});

replicaPools.forEach((pool, index) => {
  pool.on('connect', (client) => {
    console.log(`Connected to replica ${REPLICA_HOSTS[index]}`);
    applySessionTimeouts(client);
  });
  pool.on('error', (err) => console.error(`Replica ${REPLICA_HOSTS[index]} error:`, err));
});

async function waitForMaster(retries = 30, delayMs = 2000) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      await runQuery(masterPool, 'SELECT 1');
      console.log('Primary database is ready');
      return;
    } catch (err) {
      console.log(`Primary not ready (attempt ${attempt}/${retries}): ${err.message}`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw new Error('Primary database is not ready after waiting');
}

async function initDatabase() {
  await waitForMaster();

  await runQuery(masterPool, `
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        first_name VARCHAR(100) NOT NULL,
        last_name VARCHAR(100) NOT NULL,
        birth_date DATE,
        city VARCHAR(100),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

  const result = await runQuery(masterPool, 'SELECT COUNT(*) FROM users');
  if (parseInt(result.rows[0].count, 10) === 0) {
    await runQuery(
      masterPool,
      `
        INSERT INTO users (first_name, last_name, birth_date, city) VALUES
        ('Константин', 'Осипов', '1990-05-15', 'Москва'),
        ('Анна', 'Петрова', '1985-12-03', 'Санкт-Петербург'),
        ('Михаил', 'Сидоров', '1992-08-22', 'Новосибирск'),
        ('Елена', 'Козлова', '1988-03-10', 'Екатеринбург'),
        ('Дмитрий', 'Новиков', '1995-11-28', 'Казань')
      `
    );
    console.log('Sample data inserted');
  }

  console.log('Database initialized successfully');
}

async function createUser({ first_name, last_name, birth_date, city }) {
  return runQuery(
    masterPool,
    `INSERT INTO users (first_name, last_name, birth_date, city)
     VALUES ($1, $2, $3, $4)
     RETURNING id, first_name, last_name, birth_date, city, created_at`,
    [first_name, last_name, birth_date || null, city || null]
  );
}

app.get('/user/get/:id', async (req, res) => {
  try {
    const { id } = req.params;
    if (!id || Number.isNaN(Number(id))) {
      return res.status(400).json({
        error: 'Invalid user ID',
        message: 'User ID must be a valid number'
      });
    }

    const result = await tryQueryWithFallback(
      `SELECT id, first_name, last_name, birth_date, city, created_at FROM users WHERE id = $1`,
      [Number(id)]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        error: 'User not found',
        message: `User with ID ${id} does not exist`
      });
    }

    res.status(200).json(result.rows[0]);
  } catch (error) {
    console.error('Error getting user:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: 'An error occurred while retrieving the user'
    });
  }
});

app.get('/user/search', async (req, res) => {
  try {
    const { first_name, last_name } = req.query;
    if (!first_name || !last_name) {
      return res.status(400).json({
        error: 'Missing required parameters',
        message: 'Both first_name and last_name parameters are required'
      });
    }

    const result = await tryQueryWithFallback(
      `SELECT id, first_name, last_name, birth_date, city, created_at
       FROM users
       WHERE first_name ILIKE $1 AND last_name ILIKE $2`,
      [`%${first_name}%`, `%${last_name}%`]
    );

    res.status(200).json(result.rows);
  } catch (error) {
    console.error('Error searching users:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: 'An error occurred while searching users'
    });
  }
});

app.post('/user/create', async (req, res) => {
  try {
    const { first_name, last_name, birth_date, city } = req.body || {};

    if (!first_name || !last_name) {
      return res.status(400).json({
        error: 'Validation error',
        message: 'Fields first_name and last_name are required'
      });
    }

    if (birth_date && Number.isNaN(Date.parse(birth_date))) {
      return res.status(400).json({
        error: 'Validation error',
        message: 'birth_date must be a valid date in ISO format'
      });
    }

    const result = await createUser({ first_name, last_name, birth_date, city });
    res.status(201).json(result.rows[0]);
  } catch (err) {
    if (isTimeoutError(err) || /timeout/i.test(err.message)) {
      console.error('Timeout while creating user:', err.message);
      return res.status(503).json({
        error: 'Service unavailable',
        message: 'Write operation timed out due to unavailable synchronous replicas'
      });
    }
    console.error('Error creating user:', err);
    res.status(500).json({
      error: 'Internal server error',
      message: 'Failed to create user'
    });
  }
});

app.get('/health', async (req, res) => {
  try {
    const master = await runQuery(masterPool, 'SELECT CURRENT_TIMESTAMP as ts');
    const replicas = await Promise.all(
      replicaPools.map((pool) =>
        runQuery(pool, 'SELECT pg_is_in_recovery() as in_recovery, CURRENT_TIMESTAMP as ts')
      )
    );

    res.status(200).json({
      status: 'OK',
      timestamp: new Date().toISOString(),
      master: master.rows[0],
      replicas: replicas.map((r, idx) => ({
        host: REPLICA_HOSTS[idx],
        ...r.rows[0]
      }))
    });
  } catch (err) {
    res.status(500).json({ status: 'ERROR', message: err.message });
  }
});

app.use('*', (req, res) => {
  res.status(404).json({
    error: 'Not found',
    message: 'The requested endpoint does not exist'
  });
});

app.use((error, req, res, next) => {
  console.error('Unhandled error:', error);
  res.status(500).json({
    error: 'Internal server error',
    message: 'An unexpected error occurred'
  });
});

async function startServer() {
  try {
    await initDatabase();
    app.listen(PORT, () => {
      console.log(`Server is running on port ${PORT}`);
      console.log(`Health check: http://localhost:${PORT}/health`);
      console.log(`API endpoints:`);
      console.log(`  GET /user/get/{id} - Get user by ID`);
      console.log(`  GET /user/search?first_name={name}&last_name={surname} - Search users`);
      console.log(`  POST /user/create - Create user`);
    });
  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
}

startServer();

