local argparse = require("argparse")
local count = {}

function count.words(values)
   local words = 0
   for _, value in ipairs(values) do
      for _ in value:gmatch("%S+") do
         words = words + 1
      end
   end
   return words
end

function count.run(args)
   local parser = argparse("workbench-count", "Count words")
   parser:argument("text"):args("*")
   return count.words(parser:parse(args).text)
end

return count
