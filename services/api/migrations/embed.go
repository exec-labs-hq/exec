// Package migrations embeds the API's ordered SQL migrations.
package migrations

import "embed"

// Files is consumed by the migration command so migrations work independently
// of the process working directory.
//
//go:embed *.sql
var Files embed.FS
