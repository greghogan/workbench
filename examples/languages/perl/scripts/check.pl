#!/usr/bin/env perl
use strict;
use warnings;
use Carp qw(croak);
use Config;
use Cwd            qw(abs_path);
use File::Basename qw(dirname);
use File::Copy     qw(copy);
use File::Find     qw(find);
use File::Path     qw(make_path);
use File::Spec;
use File::Temp qw(tempdir);
use FindBin    qw($RealBin);

my $root = abs_path("$RealBin/..");
chdir $root or croak "Cannot enter $root: $!";
my @source = ('Makefile.PL');
find(
    {
        no_chdir => 1,
        wanted   => sub {
            my $file = $_;
            if ( $file =~ m{(?:\A|/)\.}x ) {
                $File::Find::prune = 1 if -d $file;
                return;
            }
            return if -l $file || !-f $file;
            push @source, $file
              if $file =~ m{\A bin/ | \.(?: pm | pl | t ) \z}x;
        },
    },
    grep { -d $_ } qw(bin lib scripts t)
);
@source = sort @source;
my ($role) = @ARGV;
my $prove = File::Spec->catfile( $Config{scriptdir}, 'prove' );

sub run {
    my (@command) = @_;
    system { $command[0] } @command;
    croak "Failed: @command (status $?)\n" if $? != 0;
    return;
}

sub format_sources {
    my ($write) = @_;
    require Perl::Tidy;
    for my $file (@source) {
        open my $input, '<:raw', $file or croak "Cannot read $file: $!";
        my $original = do { local $/ = undef; <$input> };
        close $input or croak "Cannot close $file: $!";
        $original =~ s/\r\n/\n/gx;
        my $formatted;
        my $status = Perl::Tidy::perltidy(
            argv        => '-npro',
            source      => \$original,
            destination => \$formatted,
        );
        croak "Could not format $file\n" if $status;
        next                             if $formatted eq $original;
        croak "Format $file with workbench check --role format-write\n"
          if !$write;
        open my $output, '>:raw', $file or croak "Cannot write $file: $!";
        print {$output} $formatted or croak "Cannot write $file: $!";
        close $output              or croak "Cannot close $file: $!";
    }
    return;
}

sub package_install {
    my $scratch = tempdir( CLEANUP => 1 );
    for my $file ( 'Makefile.PL', 'bin/workbench-count',
        'lib/Workbench/Count.pm' )
    {
        my $destination = File::Spec->catfile( $scratch, $file );
        make_path( dirname($destination) );
        copy( $file, $destination ) or croak "Cannot copy $file: $!";
    }
    chdir $scratch or croak "Cannot enter $scratch: $!";
    run( $^X, 'Makefile.PL', "INSTALL_BASE=$scratch/installed" );
    run( $Config{make} );
    run( $Config{make}, 'install' );
    my $command = "$scratch/installed/bin/workbench-count";
    open my $output, '-|', $^X, "-I$scratch/installed/lib/perl5", $command,
      '[1,2,3]'
      or croak "Cannot run the installed command: $!";
    my $json = <$output>;
    close $output or croak "The installed command failed: $?";
    croak "Unexpected output from the installed command\n"
      if !defined $json || $json ne qq{{"count":3}\n};
    chdir $root or croak "Cannot return to $root: $!";
    return;
}

sub lint_sources {
    require Perl::Critic;
    my $critic = Perl::Critic->new( -severity => 3, -profile => {} );
    my $failed = 0;
    for my $file (@source) {
        my @findings = $critic->critique($file);
        next if !@findings;
        print STDERR "$file:\n", @findings;
        $failed = 1;
    }
    croak "Perl analysis failed\n" if $failed;
    return;
}

sub cover_test {
    my $scratch = tempdir( CLEANUP => 1 );
    run( $^X, '-Ilib', "-MDevel::Cover=-db,$scratch,-select,^lib/",
        't/count.t' );
    require Devel::Cover::DB;
    my $db = Devel::Cover::DB->new( db => $scratch )->merge_runs;
    $db->calculate_summary( statement => 1 );
    my $source  = 'lib/Workbench/Count.pm';
    my $summary = $db->summary( $source, 'statement' );
    croak "Perl statement coverage is below 90%\n"
      if !$summary || $summary->{percentage} < 90;
    require JSON::PP;
    my $json = JSON::PP::encode_json(
        {
            $source => {
                statements => {
                    covered => $summary->{total} - ( $summary->{error} // 0 ),
                    total   => $summary->{total},
                },
            },
        }
    );
    make_path('coverage');
    open my $output, '>:raw', 'coverage/coverage-summary.json'
      or croak "Cannot open Perl coverage summary: $!";
    print {$output} $json or croak "Cannot write Perl coverage summary: $!";
    close $output         or croak "Cannot close Perl coverage summary: $!";
    printf "Perl statement coverage %.2f%%\n", $summary->{percentage};
    return;
}

sub audit_dependencies {
    require CPAN::Audit::Query;
    require CPAN::DistnameInfo;
    require CPANSA::DB;
    require JSON::PP;
    open my $file, '<:raw', 'cpan-archives.json'
      or croak "Cannot read CPAN lock: $!";
    my $json = do { local $/ = undef; <$file> };
    close $file or croak "Cannot close CPAN lock: $!";
    my $lock  = JSON::PP::decode_json($json);
    my $query = CPAN::Audit::Query->new( db => CPANSA::DB::db() );
    my @advisories;

    for my $path ( sort keys %{ $lock->{archives} } ) {
        my $dist    = CPAN::DistnameInfo->new("authors/id/$path");
        my $version = $dist->version
          // croak "Cannot identify locked CPAN release $path";
        push @advisories,
          map { "$path: $_->{id}\n" }
          $query->advisories_for( $dist->dist, "==$version" );
    }
    croak "CPAN advisories found:\n", sort @advisories if @advisories;
    printf "Audited %d locked CPAN archives.\n",
      scalar keys %{ $lock->{archives} };
    return;
}

my %checks = (
    format           => sub { format_sources(0) },
    'format-write'   => sub { format_sources(1) },
    lint             => \&lint_sources,
    syntax           => sub { run( $^X, '-Ilib', '-c',    $_ ) for @source },
    test             => sub { run( $^X, $prove,  '-Ilib', 't' ) },
    build            => \&package_install,
    'release-verify' => \&package_install,
    coverage         => \&cover_test,
    advisory         => \&audit_dependencies,
);
my $check = $checks{$role} // croak "Unknown Perl check role\n";
$check->();
