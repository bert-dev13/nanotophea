import mysql from "mysql2/promise"
import { closePool } from "@/lib/db/mysql"
import type { DbExecutor } from "@/lib/db/migration-helpers"
import { migration as m001 } from "@/migrations/001_initial_core_schema"
import { migration as m002 } from "@/migrations/002_performance_indexes"
import { migration as m003 } from "@/migrations/003_global_phytochemicals"
import { migration as m004 } from "@/migrations/004_nanoparticle_formulation"
import { migration as m005 } from "@/migrations/005_nanoparticle_refinements"
import { migration as m006 } from "@/migrations/006_nanoparticle_preparation_protocol"
import { migration as m007 } from "@/migrations/007_cell_line_comparison_indexes"

export interface DisposableTestDatabase {
  databaseName: string
  teardown: () => Promise<void>
}

/**
 * Provisions a dedicated disposable MySQL database, runs all migrations, and redirects
 * lib/db/mysql's pool to it so automated tests never touch real research data in nanotophea_db.
 */
export async function setupDisposableTestDatabase(prefix: string): Promise<DisposableTestDatabase> {
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_]/g, "_").slice(0, 20)
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`
  const databaseName = `hepato_test_${safePrefix}_${suffix}`

  const prevDatabaseUrl = process.env.DATABASE_URL
  const prevMysqlDatabase = process.env.MYSQL_DATABASE

  const host = process.env.MYSQL_HOST || "localhost"
  const port = Number(process.env.MYSQL_PORT || "3306")
  const user = process.env.MYSQL_USER || "root"
  const password = process.env.MYSQL_PASSWORD || ""

  const admin = await mysql.createConnection({ host, port, user, password })
  try {
    await admin.query(
      `CREATE DATABASE \`${databaseName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    )
  } finally {
    await admin.end()
  }

  const conn = await mysql.createConnection({ host, port, user, password, database: databaseName })
  try {
    const exec = conn as unknown as DbExecutor
    for (const m of [m001, m002, m003, m004, m005, m006, m007]) {
      await m.up(exec)
    }
  } finally {
    await conn.end()
  }

  // Redirect shared pool to disposable database
  await closePool()
  delete process.env.DATABASE_URL
  process.env.MYSQL_DATABASE = databaseName

  return {
    databaseName,
    teardown: async () => {
      await closePool()
      if (prevDatabaseUrl !== undefined) process.env.DATABASE_URL = prevDatabaseUrl
      else delete process.env.DATABASE_URL
      if (prevMysqlDatabase !== undefined) process.env.MYSQL_DATABASE = prevMysqlDatabase
      else delete process.env.MYSQL_DATABASE

      const cleanup = await mysql.createConnection({ host, port, user, password })
      try {
        await cleanup.query(`DROP DATABASE IF EXISTS \`${databaseName}\``)
      } finally {
        await cleanup.end()
      }
    },
  }
}
