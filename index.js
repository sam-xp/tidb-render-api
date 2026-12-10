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

const API_KEY = process.env.GENAI_API_KEY;
const BASE_URL = (process.env.GENAI_BASE_URL || '').replace(/\/+$/, '');
const CHAT_MODEL = process.env.GENAI_MODEL || 'amazon.nova-lite-v1:0';
const EMBED_MODEL = process.env.EMBEDDING_MODEL || 'amazon.titan-embed-text-v2:0';

// Helper: Generate 1024-dim vector via Titan v2
async function getEmbedding(text) {
  const res = await fetch(`${BASE_URL}/embeddings`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${API_KEY}`
    },
    body: JSON.stringify({ model: EMBED_MODEL, input: text })
  });
  const data = await res.json();
  if (!res.ok || !data?.data?.[0]?.embedding) {
    throw new Error(`Embedding failed: ${JSON.stringify(data)}`);
  }
  return JSON.stringify(data.data[0].embedding);
}

function buildEmployeeText(emp) {
  return `Employee ID #${emp.id}: ${emp.first_name} ${emp.last_name}, Email: ${emp.email}, Department: ${emp.department || 'General'}, Salary: $${emp.salary}. Notes & Skills: ${emp.notes || 'None'}`;
}

// 1. READ ALL (Excludes raw 1024-float vector array for fast UI loading)
app.get('/api/employees', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT id, first_name, last_name, email, department, salary, notes, (embedding IS NOT NULL) AS has_vector FROM employees ORDER BY id ASC'
    );
    res.json({ success: true, data: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Backfill embeddings for manually inserted SQL rows
app.post('/api/employees/sync-vectors', async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT id, first_name, last_name, email, department, salary, notes FROM employees');
    for (const row of rows) {
      const vec = await getEmbedding(buildEmployeeText(row));
      await pool.query('UPDATE employees SET embedding = ? WHERE id = ?', [vec, row.id]);
    }
    res.json({ success: true, message: `Generated RAG vector embeddings for ${rows.length} employee(s).` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 2. CREATE WITH MANUAL ID + AUTO-EMBEDDING
app.post('/api/employees', async (req, res) => {
  const { id, first_name, last_name, email, department, salary, notes } = req.body;
  if (!id || !first_name || !last_name || !email) {
    return res.status(400).json({ success: false, error: 'ID, First Name, Last Name, and Email are required.' });
  }
  try {
    const emp = {
      id: Number(id),
      first_name,
      last_name,
      email,
      department: department || 'General',
      salary: Number(salary) || 0,
      notes: notes || ''
    };
    const vec = await getEmbedding(buildEmployeeText(emp));
    await pool.query(
      'INSERT INTO employees (id, first_name, last_name, email, department, salary, notes, embedding) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [emp.id, emp.first_name, emp.last_name, emp.email, emp.department, emp.salary, emp.notes, vec]
    );
    res.status(201).json({ success: true, message: `Employee #${emp.id} created & embedded.` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3. UPDATE BY MANUAL ID + RE-EMBEDDING
app.put('/api/employees/:id', async (req, res) => {
  const id = Number(req.params.id);
  const { first_name, last_name, email, department, salary, notes } = req.body;
  try {
    const [existing] = await pool.query('SELECT * FROM employees WHERE id = ?', [id]);
    if (existing.length === 0) {
      return res.status(404).json({ success: false, error: `No employee found with ID #${id}.` });
    }
    const merged = {
      id,
      first_name: first_name || existing[0].first_name,
      last_name: last_name || existing[0].last_name,
      email: email || existing[0].email,
      department: department || existing[0].department,
      salary: salary !== undefined && salary !== '' ? Number(salary) : Number(existing[0].salary),
      notes: notes !== undefined && notes !== '' ? notes : existing[0].notes
    };
    const vec = await getEmbedding(buildEmployeeText(merged));
    await pool.query(
      'UPDATE employees SET first_name = ?, last_name = ?, email = ?, department = ?, salary = ?, notes = ?, embedding = ? WHERE id = ?',
      [merged.first_name, merged.last_name, merged.email, merged.department, merged.salary, merged.notes, vec, id]
    );
    res.json({ success: true, message: `Employee #${id} updated & re-embedded.` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 4. DELETE BY MANUAL ID (Called by UI or Confirmation Button)
app.delete('/api/employees/:id', async (req, res) => {
  const id = Number(req.params.id);
  try {
    const [result] = await pool.query('DELETE FROM employees WHERE id = ?', [id]);
    if (result.affectedRows === 0) {
      return res.status(404).json({ success: false, error: `No employee found with ID #${id}.` });
    }
    res.json({ success: true, message: `Employee #${id} permanently deleted.` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 5. RAG + TOOL-CALLING AGENT ENDPOINT
const AGENT_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'create_employee',
      description: 'Insert a new employee into TiDB with a manual numeric ID.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'number', description: 'Unique manual numeric ID' },
          first_name: { type: 'string' },
          last_name: { type: 'string' },
          email: { type: 'string' },
          department: { type: 'string' },
          salary: { type: 'number' },
          notes: { type: 'string', description: 'Skills, role summary, or notes' }
        },
        required: ['id', 'first_name', 'last_name', 'email']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'update_employee',
      description: 'Update an existing employee record by their manual numeric ID.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'number', description: 'Target employee manual ID' },
          first_name: { type: 'string' },
          last_name: { type: 'string' },
          email: { type: 'string' },
          department: { type: 'string' },
          salary: { type: 'number' },
          notes: { type: 'string' }
        },
        required: ['id']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'request_delete_employee',
      description: 'Request human confirmation before deleting an employee by manual ID.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'number', description: 'Manual ID of employee to delete' }
        },
        required: ['id']
      }
    }
  }
];

app.post('/api/chat', async (req, res) => {
  const question = (req.body.question || '').trim();
  if (!question) return res.json({ reply: 'Please enter a question or command.' });

  try {
    // Step A: RAG Vector Retrieval from TiDB
    const queryVec = await getEmbedding(question);
    const [ragRows] = await pool.query(
      `SELECT id, first_name, last_name, email, department, salary, notes,
              VEC_COSINE_DISTANCE(embedding, ?) AS distance
       FROM employees
       WHERE embedding IS NOT NULL
       ORDER BY distance ASC
       LIMIT 5`,
      [queryVec]
    );

    // Also fetch lightweight table metadata for exact counts/math
    const [allRows] = await pool.query(
      'SELECT id, first_name, last_name, email, department, salary, notes FROM employees ORDER BY id ASC'
    );
    const structuredRows = allRows.map(r => ({ ...r, salary: Number(r.salary) }));

    const systemPrompt = `You are a strict TiDB Database Agent for the employees table.
Rules:
1. Answer questions using ONLY the retrieved database records below. Never use outside knowledge or output raw JSON.
2. When the user asks to add/create, update/change, or delete/remove an employee, ALWAYS call the appropriate tool.
3. For deletions, call "request_delete_employee" so the user receives a confirmation prompt in the UI.
4. If creating an employee and the user did not specify a manual ID, email, first name, or last name, ask them to provide the missing fields before calling the tool.

TOP SEMANTIC RAG MATCHES (Vector Similarity):
${JSON.stringify(ragRows.map(r => ({ ...r, salary: Number(r.salary) })))}

ALL TABLE RECORDS (For exact counts & numeric salary filters):
${JSON.stringify(structuredRows)}`;

    const messages = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: question }
    ];

    // Step B: Call Nova Lite with Tools
    const aiRes = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${API_KEY}`
      },
      body: JSON.stringify({
        model: CHAT_MODEL,
        messages,
        tools: AGENT_TOOLS,
        tool_choice: 'auto',
        temperature: 0.1
      })
    });

    const aiData = await aiRes.json();
    if (!aiRes.ok) {
      return res.status(500).json({ reply: `Model Error: ${aiData.error?.message || aiRes.statusText}` });
    }

    const choice = aiData?.choices?.[0]?.message;
    const toolCalls = choice?.tool_calls;

    // Step C: Handle Tool Execution if Agent triggered a CRUD tool
    if (Array.isArray(toolCalls) && toolCalls.length > 0) {
      const call = toolCalls[0];
      const fnName = call.function.name;
      const args = JSON.parse(call.function.arguments || '{}');

      // 1. Delete requires human confirmation in UI
      if (fnName === 'request_delete_employee') {
        const target = structuredRows.find(r => r.id === Number(args.id));
        if (!target) {
          return res.json({ reply: `Cannot delete: No employee found with ID #${args.id}.` });
        }
        return res.json({
          reply: `⚠️ Confirm deletion of Employee #${target.id} (${target.first_name} ${target.last_name}, ${target.department})?`,
          pendingDelete: {
            id: target.id,
            name: `${target.first_name} ${target.last_name}`
          }
        });
      }

      // 2. Create Employee Tool
      let toolResultMsg = '';
      if (fnName === 'create_employee') {
        const emp = {
          id: Number(args.id),
          first_name: args.first_name,
          last_name: args.last_name,
          email: args.email,
          department: args.department || 'General',
          salary: Number(args.salary) || 0,
          notes: args.notes || ''
        };
        const vec = await getEmbedding(buildEmployeeText(emp));
        await pool.query(
          'INSERT INTO employees (id, first_name, last_name, email, department, salary, notes, embedding) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [emp.id, emp.first_name, emp.last_name, emp.email, emp.department, emp.salary, emp.notes, vec]
        );
        toolResultMsg = `Successfully created Employee #${emp.id} (${emp.first_name} ${emp.last_name}) and stored vector embedding.`;
      }

      // 3. Update Employee Tool
      if (fnName === 'update_employee') {
        const id = Number(args.id);
        const existing = structuredRows.find(r => r.id === id);
        if (!existing) {
          toolResultMsg = `Failed: No employee found with ID #${id}.`;
        } else {
          const merged = {
            id,
            first_name: args.first_name || existing.first_name,
            last_name: args.last_name || existing.last_name,
            email: args.email || existing.email,
            department: args.department || existing.department,
            salary: args.salary !== undefined ? Number(args.salary) : existing.salary,
            notes: args.notes !== undefined ? args.notes : existing.notes
          };
          const vec = await getEmbedding(buildEmployeeText(merged));
          await pool.query(
            'UPDATE employees SET first_name = ?, last_name = ?, email = ?, department = ?, salary = ?, notes = ?, embedding = ? WHERE id = ?',
            [merged.first_name, merged.last_name, merged.email, merged.department, merged.salary, merged.notes, vec, id]
          );
          toolResultMsg = `Successfully updated Employee #${id} (${merged.first_name} ${merged.last_name}) and refreshed vector embedding.`;
        }
      }

      return res.json({
        reply: `✓ ${toolResultMsg}`,
        actionPerformed: true
      });
    }

    // Standard RAG Q&A Response
    res.json({ reply: choice?.content || 'No answer generated.' });
  } catch (err) {
    res.status(500).json({ reply: `Agent Error: ${err.message}` });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
