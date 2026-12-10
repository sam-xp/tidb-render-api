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

// 5. DB-RESTRICTED CHATBOT ENDPOINT
app.post('/api/chat', async (req, res) => {
  const question = (req.body.question || '').toLowerCase().trim();
  if (!question) {
    return res.json({ reply: 'Please ask a question about the employees database.' });
  }

  try {
    const [rows] = await pool.query('SELECT * FROM employees ORDER BY id ASC');
    if (rows.length === 0) {
      return res.json({ reply: 'The employees database is currently empty.' });
    }

    // Strict Database-Only Query Interpreter
    if (question.includes('how many') || question.includes('count') || question.includes('total employee')) {
      return res.json({ reply: `There are currently ${rows.length} employee(s) in the database.` });
    }

    if (question.includes('highest') || question.includes('max salary') || question.includes('top paid')) {
      const top = rows.reduce((a, b) => (Number(a.salary) > Number(b.salary) ? a : b));
      return res.json({
        reply: `Highest paid employee: ${top.first_name} ${top.last_name} (ID #${top.id}) in ${top.department} earning $${Number(top.salary).toLocaleString()}.`
      });
    }

    if (question.includes('lowest') || question.includes('min salary')) {
      const low = rows.reduce((a, b) => (Number(a.salary) < Number(b.salary) ? a : b));
      return res.json({
        reply: `Lowest paid employee: ${low.first_name} ${low.last_name} (ID #${low.id}) in ${low.department} earning $${Number(low.salary).toLocaleString()}.`
      });
    }

    if (question.includes('average') || question.includes('avg')) {
      const avg = rows.reduce((sum, r) => sum + Number(r.salary), 0) / rows.length;
      return res.json({ reply: `The average salary across ${rows.length} employees is $${avg.toFixed(2)}.` });
    }

    if (question.includes('list') || question.includes('all') || question.includes('who')) {
      const summary = rows.map(r => `#${r.id} ${r.first_name} ${r.last_name} (${r.department}, $${r.salary})`).join(' | ');
      return res.json({ reply: `Database Records: ${summary}` });
    }

    // Search by specific ID, Name, Email, or Department
    const matches = rows.filter(r =>
      question.includes(String(r.id)) ||
      question.includes(r.first_name.toLowerCase()) ||
      question.includes(r.last_name.toLowerCase()) ||
      question.includes(r.email.toLowerCase()) ||
      (r.department && question.includes(r.department.toLowerCase()))
    );

    if (matches.length > 0) {
      const details = matches
        .map(m => `ID #${m.id}: ${m.first_name} ${m.last_name} | Dept: ${m.department} | Salary: $${m.salary} | Email: ${m.email}`)
        .join('\n');
      return res.json({ reply: details });
    }

    return res.json({
      reply: 'I am restricted to answering questions from the employees database only. Try asking about employee counts, salaries (highest/lowest/average), a specific ID, name, or department.'
    });
  } catch (err) {
    res.status(500).json({ reply: `Database error: ${err.message}` });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
