-- Per-shift stop times (Morning/Day) for double-shift timetable
CREATE TABLE IF NOT EXISTS route_shift_stops (
  id            INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  route_id      INT NOT NULL,
  shift_key     VARCHAR(20) NOT NULL,
  sequence      INT NOT NULL,
  name          VARCHAR(180) NOT NULL,
  scheduled_time VARCHAR(10) NULL,
  latitude      DECIMAL(10,7) NULL,
  longitude     DECIMAL(10,7) NULL,
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_route_shift_stop (route_id, shift_key, sequence),
  KEY idx_route_shift_stops_route (route_id),
  CONSTRAINT fk_route_shift_stops_route FOREIGN KEY (route_id) REFERENCES routes(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
