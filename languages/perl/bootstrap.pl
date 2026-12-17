use strict;
use warnings;
use Config;

my ( $prefix, @packages ) = @ARGV;
my $make = $Config{make};

sub run {
    my ( $cwd, $command, @args ) = @_;
    system { $command } $command, @args;
    die "$cwd: could not run $command: $!\n" if $? == -1;
    die "$cwd: $command failed (status $?)\n" if $? != 0;
}

for my $source (@packages) {
    chdir $source or die "$source: $!\n";
    run( $source, $^X, 'Makefile.PL', "INSTALL_BASE=$prefix" );
    run( $source, $make, 'install' );
}
