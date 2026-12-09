const express = require('express');
const mysql = require('mysql2/promise');

const app = express();
app.use(express.json());

const pool = mysql.createPool({
  host: process.env.TIDB_HOST,
  port: Number(process.env.TIDB_PORT) || 4000,
  user: process.env.TIDB_USER,
  password: process.env.TIDB_PASSWORD,
  database: process.env.TIDB_DATABASE || 'test',
  ssl: {
    minVersion: 'TLSv1.2',
    rejectUnauthorized: true
  },
  waitForConnections: true,
  connectionLimit: 10
});

// Root route to confirm server is live
app.get('/', (req, res) => {
  res.send('TiDB + Render API is running! Visit /employees to view records.');
});

// Fetch all dummy employees
app.get('/employees', async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT * FROM employees');
    res.json({ success: true, data: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Add a new dummy employee
app.post('/employees', async (req, res) => {
  const { first_name, last_name, email, department, salary } = req.body;
  try {
    const [result] = await pool.query(
      'INSERT INTO employees (first_name, last_name, email, department, salary) VALUES (?, ?, ?, ?, ?)',
      [first_name, last_name, email, department, salary]
    );
    res.status(201).json({ success: true, insertedId: result.insertId.toString() });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
