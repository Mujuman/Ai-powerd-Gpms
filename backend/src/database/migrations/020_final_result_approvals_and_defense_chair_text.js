export async function up(connection) {
  await connection.query(`
    CREATE TABLE IF NOT EXISTS project_final_results (
      id CHAR(36) NOT NULL,
      department_id CHAR(36) NOT NULL,
      group_id CHAR(36) NOT NULL,
      student_user_id CHAR(36) NOT NULL,
      advisor_mark DECIMAL(6,2) NULL,
      examiner1_mark DECIMAL(6,2) NULL,
      examiner2_mark DECIMAL(6,2) NULL,
      total_mark DECIMAL(7,2) NULL,
      status ENUM('draft', 'approved', 'locked') NOT NULL DEFAULT 'approved',
      is_locked BOOLEAN NOT NULL DEFAULT TRUE,
      approved_by CHAR(36) NULL,
      approved_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      last_modified_by CHAR(36) NULL,
      last_modified_at DATETIME(3) NULL,
      modification_reason TEXT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_project_final_result_student (group_id, student_user_id),
      KEY idx_project_final_results_dept (department_id, status, is_locked),
      CONSTRAINT fk_final_results_department FOREIGN KEY (department_id)
        REFERENCES departments (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_final_results_group FOREIGN KEY (group_id)
        REFERENCES student_groups (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_final_results_student FOREIGN KEY (student_user_id)
        REFERENCES users (id) ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_final_results_approver FOREIGN KEY (approved_by)
        REFERENCES users (id) ON UPDATE RESTRICT ON DELETE SET NULL,
      CONSTRAINT fk_final_results_modifier FOREIGN KEY (last_modified_by)
        REFERENCES users (id) ON UPDATE RESTRICT ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `)

  await connection.query(`
    ALTER TABLE defense_schedules
      ADD COLUMN chairperson_name VARCHAR(160) NULL AFTER venue
  `)
}
