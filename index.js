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

// 5. DB-RESTRICTED AI CHATBOT ENDPOINT (Numeric Casting + Natural Formatting)
app.post('/api/chat', async (req, res) => {
  const question = (req.body.question || '').trim();
  if (!question) {
    return res.json({ reply: 'Please ask a question about the employees database.' });
  }

  try {
    // 1. Fetch live rows from TiDB and cast salary to a real number
    const [rawRows] = await pool.query(
      'SELECT id, first_name, last_name, email, department, salary, hire_date FROM employees ORDER BY id ASC'
    );
    const rows = rawRows.map(r => ({
      ...r,
      salary: Number(r.salary)
    }));

    const apiKey = process.env.GENAI_API_KEY;
    const baseUrl = (process.env.GENAI_BASE_URL || '').replace(/\/+$/, '');
    const model = process.env.GENAI_MODEL || 'amazon.nova-lite-v1:0';

    if (!apiKey || !baseUrl) {
      return res.json({ reply: 'Missing GENAI_API_KEY or GENAI_BASE_URL in Render Environment Variables.' });
    }

    // 2. Improved grounding & formatting prompt
    const systemPrompt = `You are a helpful database assistant for an employees table.
Rules:
1. Answer strictly using ONLY the JSON records provided below. Do not use outside knowledge.
2. Always respond in clean, concise natural language sentences or bullet points. NEVER output raw JSON or code blocks.
3. Perform accurate numeric comparisons on the "salary" field. If a filter matches 0 employees, explicitly state that no employees meet that condition (e.g., "No employees currently have a salary below $80,000.").
4. Only say "That information is not available in the employees database" if the user asks about topics completely unrelated to the table (like weather, sports, or missing columns).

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
        temperature: 0.1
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

// TEMPORARY PREFLIGHT DIAGNOSTIC ROUTE
app.get('/api/preflight', async (req, res) => {
  const report = {
    tidbVector: { ok: false, detail: '' },
    embeddings: { ok: false, detail: '' },
    toolCalling: { ok: false, detail: '' }
  };

  const apiKey = process.env.GENAI_API_KEY;
  const baseUrl = (process.env.GENAI_BASE_URL || '').replace(/\/+$/, '');
  const chatModel = process.env.GENAI_MODEL || 'amazon.nova-lite-v1:0';
  const embedModel = process.env.EMBEDDING_MODEL || 'amazon.titan-embed-text-v2:0';

  // 1. Test TiDB Vector Support
  try {
    const [ver] = await pool.query('SELECT VERSION() AS v');
    const [vec] = await pool.query("SELECT VEC_COSINE_DISTANCE('[1,0,0]', '[0,1,0]') AS dist");
    report.tidbVector = {
      ok: true,
      detail: `TiDB ${ver[0].v} supports VECTOR (cosine test = ${vec[0].dist})`
    };
  } catch (err) {
    report.tidbVector = { ok: false, detail: err.message };
  }

  // 2. Test Corporate Gateway /embeddings with Titan v2
  try {
    const embRes = await fetch(`${baseUrl}/embeddings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: embedModel,
        input: 'Test employee engineering profile'
      })
    });
    const embData = await embRes.json();
    const vector = embData?.data?.[0]?.embedding;
    if (embRes.ok && Array.isArray(vector)) {
      report.embeddings = {
        ok: true,
        detail: `${embedModel} returned vector of length ${vector.length}`
      };
    } else {
      report.embeddings = {
        ok: false,
        detail: `HTTP ${embRes.status}: ${JSON.stringify(embData)}`
      };
    }
  } catch (err) {
    report.embeddings = { ok: false, detail: err.message };
  }

  // 3. Test Corporate Gateway Tool Calling with Nova Lite
  try {
    const toolRes = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: chatModel,
        messages: [{ role: 'user', content: 'Delete employee with ID 101' }],
        tools: [
          {
            type: 'function',
            function: {
              name: 'request_delete_employee',
              description: 'Request confirmation to delete an employee by ID',
              parameters: {
                type: 'object',
                properties: { id: { type: 'number' } },
                required: ['id']
              }
            }
          }
        ],
        tool_choice: 'auto'
      })
    });
    const toolData = await toolRes.json();
    const calls = toolData?.choices?.[0]?.message?.tool_calls;
    if (toolRes.ok && Array.isArray(calls) && calls.length > 0) {
      report.toolCalling = {
        ok: true,
        detail: `${chatModel} triggered tool "${calls[0].function.name}" with args ${calls[0].function.arguments}`
      };
    } else {
      report.toolCalling = {
        ok: false,
        detail: `HTTP ${toolRes.status}: ${JSON.stringify(toolData?.choices?.[0]?.message || toolData)}`
      };
    }
  } catch (err) {
    report.toolCalling = { ok: false, detail: err.message };
  }

  res.json(report);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
