export async function up(connection) {
  await connection.query('DROP TRIGGER IF EXISTS trg_audit_logs_prevent_update')
  await connection.query(`
    CREATE TRIGGER trg_audit_logs_prevent_update
    BEFORE UPDATE ON audit_logs
    FOR EACH ROW
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'audit_logs is append-only: UPDATE is prohibited'
  `)

  await connection.query('DROP TRIGGER IF EXISTS trg_audit_logs_prevent_delete')
  await connection.query(`
    CREATE TRIGGER trg_audit_logs_prevent_delete
    BEFORE DELETE ON audit_logs
    FOR EACH ROW
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'audit_logs is append-only: DELETE is prohibited'
  `)
}
