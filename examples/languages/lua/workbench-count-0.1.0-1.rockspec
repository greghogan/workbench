rockspec_format = "3.0"
package = "workbench-count"
version = "0.1.0-1"
source = { url = "file://." }
description = { summary = "Count words", license = "Apache-2.0" }
dependencies = { "lua >= 5.4, < 5.5", "argparse == 0.7.2-1" }
test_dependencies = { "luacheck == 1.2.0-1", "luacov == 0.16.0-1", "busted == 2.3.0-1" }
build = { type = "builtin", modules = { count = "src/count.lua" } }
