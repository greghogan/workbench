const std = @import("std");
const counter = @import("counter");

pub fn main(init: std.process.Init) !void {
    const args = try init.minimal.args.toSlice(init.arena.allocator());
    if (args.len != 2) {
        try std.Io.File.stderr().writeStreamingAll(init.io, "usage: workbench-count TEXT\n");
        std.process.exit(1);
    }
    var buffer: [64]u8 = undefined;
    const result = try std.fmt.bufPrint(&buffer, "{{\"words\":{d}}}\n", .{counter.countWords(args[1])});
    try std.Io.File.stdout().writeStreamingAll(init.io, result);
}
