export async function up(connection) {
  await connection.query(`
    CREATE TABLE IF NOT EXISTS notifications (
      id CHAR(36) NOT NULL,
      user_id CHAR(36) NOT NULL,
      category VARCHAR(64) NOT NULL,
      title VARCHAR(180) NOT NULL,
      message TEXT NOT NULL,
      link VARCHAR(255) NULL,
      is_read BOOLEAN NOT NULL DEFAULT FALSE,
      read_at DATETIME(3) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      PRIMARY KEY (id),
      KEY idx_notifications_user_read_time (user_id, is_read, created_at),
      CONSTRAINT fk_notifications_user FOREIGN KEY (user_id)
        REFERENCES users (id) ON UPDATE RESTRICT ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `)

  await connection.query(`
    ALTER TABLE project_advisor_assignments
      ADD COLUMN response_status ENUM('pending', 'accepted', 'rejected')
        NOT NULL DEFAULT 'pending' AFTER is_active,
      ADD COLUMN response_note TEXT NULL AFTER response_status,
      ADD COLUMN responded_at DATETIME(3) NULL AFTER response_note
  `)

  await connection.query(`
    UPDATE project_advisor_assignments
       SET response_status = 'accepted',
           responded_at = assigned_at
     WHERE is_active = TRUE
  `)
}
