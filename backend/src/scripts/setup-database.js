const mysql = require('mysql2/promise');
require('dotenv').config();

/**
 * Initialize database schema
 * Run this script ONCE to set up the database
 */

async function setupDatabase() {
  console.log('Setting up database...');

  let connection;
  try {
    // Connect to MySQL server (without selecting database)
    connection = await mysql.createConnection({
      host: process.env.DB_HOST || 'localhost',
      user: process.env.DB_USER || 'root',
      password: process.env.DB_PASSWORD || '',
      waitForConnections: true,
      connectionLimit: 1,
      queueLimit: 0,
    });

    // Read schema file
    const fs = require('fs');
    const schemaPath = require('path').join(__dirname, '../../../database/schema.sql');
    const schema = fs.readFileSync(schemaPath, 'utf8');

    // Execute each statement individually
    const statements = schema.split(';').filter((stmt) => stmt.trim());

    for (const statement of statements) {
      const trimmed = statement.trim();
      if (!trimmed) continue;

      try {
        // Use query instead of execute for DDL/USE statements
        await connection.query(trimmed);
        console.log('✓', trimmed.substring(0, 60).replace(/\n/g, ' ') + '...');
      } catch (error) {
        // Ignore "database already exists" errors
        if (
          error.message.includes('already exists') ||
          error.code === 'ER_DB_CREATE_EXISTS'
        ) {
          console.log('✓ (Already exists)', trimmed.substring(0, 50));
        } else {
          console.error('✗ Error:', error.message);
        }
      }
    }

    console.log('\n✓ Database setup completed!');
  } catch (error) {
    console.error('Setup failed:', error.message);
  } finally {
    if (connection) {
      await connection.end();
    }
  }
}

setupDatabase();
