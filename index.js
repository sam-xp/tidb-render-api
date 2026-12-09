const express = require('express');
const mysql = require('mysql2/promise');
const swaggerUi = require('swagger-ui-express');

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

// OpenAPI / Swagger Specification for /docs
const swaggerDocument = {
  openapi: '3.0.0',
  info: {
    title: 'TiDB Employee API',
    version: '1.0.0',
    description: 'Interactive browser tester for TiDB Cloud CRUD operations'
  },
  paths: {
    '/employees': {
      get: {
        summary: 'Get all employees',
        responses: { 200: { description: 'List of employees' } }
      },
      post: {
        summary: 'Create a new employee',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  first_name: { type: 'string', example: 'Neha' },
                  last_name: { type: 'string', example: 'Gupta' },
                  email: { type: 'string', example: 'neha.gupta@example.com' },
                  department: { type: 'string', example: 'Marketing' },
                  salary: { type: 'number', example: 78000 }
                }
              }
            }
          }
        },
        responses: { 201: { description: 'Employee created' } }
      }
    },
    '/employees/{id}': {
      put: {
        summary: 'Update an employee by ID',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  department: { type: 'string', example: 'Engineering' },
                  salary: { type: 'number', example: 95000 }
                }
              }
            }
          }
        },
        responses: { 200: { description: 'Employee updated' } }
      },
      delete: {
        summary: 'Delete an employee by ID',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { 200: { description: 'Employee deleted' } }
      }
    }
  }
};

// Mount interactive /docs page
app.use('/docs', swaggerUi.serve, swaggerUi.setup(swaggerDocument));

// Redirect root URL straight to /docs
app.get('/', (req, res) => {
  res.redirect('/docs');
});

// 1. READ: Fetch all employees
app.get('/employees', async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT * FROM employees');
    res.json({ success: true, data: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 2. CREATE: Add a new employee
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

// 3. UPDATE: Modify an employee by ID
app.put('/employees/:id', async (req, res) => {
  const { id } = req.params;
  const { department, salary } = req.body;
  try {
    const [result] = await pool.query(
      'UPDATE employees SET department = ?, salary = ? WHERE id = ?',
      [department, salary, id]
    );
    res.json({ success: true, affectedRows: result.affectedRows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 4. DELETE: Remove an employee by ID
app.delete('/employees/:id', async (req, res) => {
  const { id } = req.params;
  try {
    const [result] = await pool.query('DELETE FROM employees WHERE id = ?', [id]);
    res.json({ success: true, affectedRows: result.affectedRows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
