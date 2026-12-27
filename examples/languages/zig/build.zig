const std = @import("std");

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});

    const mod = b.addModule("counter", .{
        .root_source_file = b.path("src/root.zig"),
        .target = target,
    });

    const exe = b.addExecutable(.{
        .name = "workbench-count",
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/main.zig"),
            .target = target,
            .optimize = optimize,
            .imports = &.{
                .{ .name = "counter", .module = mod },
            },
        }),
    });

    b.installArtifact(exe);

    const mod_tests = b.addTest(.{
        .root_module = mod,
    });

    const run_mod_tests = b.addRunArtifact(mod_tests);

    const cli = b.addRunArtifact(exe);
    cli.addArg("one  two\tthree");
    cli.expectStdOutEqual("{\"words\":3}\n");

    const usage = b.addRunArtifact(exe);
    usage.expectStdErrEqual("usage: workbench-count TEXT\n");
    usage.expectExitCode(1);

    const tests = b.step("test", "Test the library and the command");
    tests.dependOn(&run_mod_tests.step);
    tests.dependOn(&cli.step);
    tests.dependOn(&usage.step);
}
