local root = assert(arg[0]:match("^(.*[/\\])"))
local entry = root .. "app/" .. table.remove(arg, 1)
local series = table.remove(arg, 1)
local modules = root .. "share/lua/" .. series .. "/"
local native = root .. "lib/lua/" .. series .. "/"
local extension = package.config:sub(1, 1) == "\\" and ".dll" or ".so"
package.path = root .. "app/?.lua;" .. root .. "app/?/init.lua;" .. modules .. "?.lua;" .. modules .. "?/init.lua"
package.cpath = native .. "?" .. extension
arg[0] = entry
assert(loadfile(entry))(table.unpack(arg))
