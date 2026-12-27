const std = @import("std");

pub fn countWords(text: []const u8) usize {
    var tokens = std.mem.tokenizeAny(u8, text, " \t\r\n\x0b\x0c");
    var total: usize = 0;
    while (tokens.next() != null) total += 1;
    return total;
}

test "empty input and runs of ASCII whitespace" {
    try std.testing.expectEqual(0, countWords(""));
    try std.testing.expectEqual(0, countWords(" \t\r\n"));
    try std.testing.expectEqual(3, countWords(" one\t two\nthree "));
    try std.testing.expectEqual(2, countWords("café λ"));
}
