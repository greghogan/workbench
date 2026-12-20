local here = assert(arg[0]:match("^(.*[/\\])"))
package.path = here .. "?.lua;" .. here .. "../share/lua/5.4/?.lua;" .. here .. "../share/lua/5.4/?/init.lua"
print(require("count").run(arg))
