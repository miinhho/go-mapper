// Package pool models a dependency that creates one database handle on demand.
package pool

import (
	"database/sql"
	"database/sql/driver"
	"sync"
)

// sql.Open creates the pool lazily. This workload never requests a connection.
type offlineDriver struct{}

func (offlineDriver) Open(string) (driver.Conn, error) { return nil, driver.ErrBadConn }

var (
	once   sync.Once
	handle *sql.DB
)

func Open() (*sql.DB, bool) {
	created := false
	once.Do(func() {
		sql.Register("offline", offlineDriver{})
		var err error
		handle, err = sql.Open("offline", "")
		if err != nil {
			panic(err)
		}
		created = true
	})
	return handle, created
}
