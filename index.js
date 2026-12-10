const express = require('express');
const path = require('path');
const mysql = require('mysql2/promise');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const pool = mysql.createPool({
  host: process.env.TIDB_HOST,
  port: Number(process.env.TIDB_PORT) || 4000,
  user: process.env.TIDB_USER,
  password: process.env.TIDB_PASSWORD,
  database: process.env.TIDB_DATABASE || 'test',
  ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
  waitForConnections: true,
  connectionLimit: 10
});

// 1. READ ALL
app.get('/api/employees', async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT * FROM employees ORDER BY id ASC');
    res.json({ success: true, data: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 2. CREATE WITH MANUAL ID
app.post('/api/employees', async (req, res) => {
  const { id, first_name, last_name, email, department, salary } = req.body;
  if (!id || !first_name || !last_name || !email) {
    return res.status(400).json({ success: false, error: 'ID, First Name, Last Name, and Email are required.' });
  }
  try {
    await pool.query(
      'INSERT INTO employees (id, first_name, last_name, email, department, salary) VALUES (?, ?, ?, ?, ?, ?)',
      [Number(id), first_name, last_name, email, department || 'General', Number(salary) || 0]
    );
    res.status(201).json({ success: true, message: `Employee #${id} created successfully.` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3. UPDATE BY MANUAL ID
app.put('/api/employees/:id', async (req, res) => {
  const id = Number(req.params.id);
  const { first_name, last_name, email, department, salary } = req.body;
  try {
    const [result] = await pool.query(
      'UPDATE employees SET first_name = ?, last_name = ?, email = ?, department = ?, salary = ? WHERE id = ?',
      [first_name, last_name, email, department, Number(salary), id]
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ success: false, error: `No employee found with ID #${id}.` });
    }
    res.json({ success: true, message: `Employee #${id} updated successfully.` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 4. DELETE BY MANUAL ID
app.delete('/api/employees/:id', async (req, res) => {
  const id = Number(req.params.id);
  try {
    const [result] = await pool.query('DELETE FROM employees WHERE id = ?', [id]);
    if (result.affectedRows === 0) {
      return res.status(404).json({ success: false, error: `No employee found with ID #${id}.` });
    }
    res.json({ success: true, message: `Employee #${id} deleted successfully.` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 5. DB-RESTRICTED AI CHATBOT ENDPOINT (Grounded strictly on TiDB rows)
app.post('/api/chat', async (req, res) => {
  const question = (req.body.question || '').trim();
  if (!question) {
    return res.json({ reply: 'Please ask a question about the employees database.' });
  }

  try {
    // 1. Fetch live rows from TiDB
    const [rows] = await pool.query(
      'SELECT id, first_name, last_name, email, department, salary, hire_date FROM employees ORDER BY id ASC'
    );

    const apiKey = process.env.GENAI_API_KEY;
    const baseUrl = (process.env.GENAI_BASE_URL || '').replace(/\/+$/, '');
    const model = process.env.GENAI_MODEL || 'amazon.nova-lite-v1:0';

    if (!apiKey || !baseUrl) {
      return res.json({ reply: 'Missing GENAI_API_KEY or GENAI_BASE_URL in Render Environment Variables.' });
    }

    // 2. Strict grounding prompt so the model only uses TiDB data
    const systemPrompt = `You are a strict database assistant for an employees table.
Answer the user's question using ONLY the JSON records provided below.
Do NOT use outside knowledge or guess missing facts. If the answer cannot be found in the database records, reply: "That information is not available in the employees database."
Keep answers concise, clear, and accurate.

LIVE TIDB RECORDS:
${JSON.stringify(rows)}`;

    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: question }
        ],
        temperature: 0
      })
    });

    const data = await response.json();

    if (!response.ok) {
      return res.status(500).json({ reply: `Model API Error: ${data.error?.message || response.statusText}` });
    }

    const reply = data?.choices?.[0]?.message?.content || 'No response generated from database.';
    res.json({ reply });
  } catch (err) {
    res.status(500).json({ reply: `Server Error: ${err.message}` });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
