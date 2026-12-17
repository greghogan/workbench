#!/usr/bin/env perl
use strict;
use warnings;
use Carp qw(croak);
use Config;
use Cwd                qw(abs_path);
use ExtUtils::Manifest qw(maniread);
use File::Basename     qw(dirname);
use File::Copy         qw(copy);
use File::Find         qw(find);
use File::Path         qw(make_path);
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

sub verify_install {
    my ($installed) = @_;
    my $command = File::Spec->catfile( $installed, 'bin', 'workbench-count' );
    my $library = File::Spec->catdir( $installed, 'lib', 'perl5' );
    open my $output, '-|', $^X, "-I$library", $command, '[1,2,3]'
      or croak "Cannot run the installed command: $!";
    my $json = <$output>;
    close $output or croak "The installed command failed: $?";
    croak "Unexpected output from the installed command\n"
      if !defined $json || $json ne qq{{"count":3}\n};
    return;
}

sub package_install {
    my ($installed) = @_;
    my $scratch = tempdir( CLEANUP => 1 );
    $installed //= File::Spec->catdir( $scratch, 'installed' );
    $installed = File::Spec->rel2abs($installed);
    my $manifest = maniread('MANIFEST');
    croak "MANIFEST must list Makefile.PL"
      if !exists $manifest->{'Makefile.PL'};
    for my $file ( sort keys %{$manifest} ) {
        croak "Invalid package source: $file"
          if $file =~ m{(?:\A|/)\.{1,2}(?:/|\z)|[\\:]|\A/}x;
        my @parts  = split m{/}x, $file;
        my $parent = '.';
        for my $part (@parts) {
            $parent = File::Spec->catfile( $parent, $part );
            croak "Package source is a symlink: $file" if -l $parent;
        }
        croak "Package source is not a regular file: $file" if !-f $file;
        my $destination = File::Spec->catfile( $scratch, @parts );
        make_path( dirname($destination) );
        copy( $file, $destination ) or croak "Cannot copy $file: $!";
    }
    chdir $scratch or croak "Cannot enter $scratch: $!";
    run( $^X, 'Makefile.PL', "INSTALL_BASE=$installed" );
    run( $Config{make} );
    run( $Config{make}, 'install' );
    chdir $root or croak "Cannot return to $root: $!";
    verify_install($installed);
    return;
}

sub lint_sources {
    require Perl::Critic;
    my $critic = Perl::Critic->new( -profile => '.perlcriticrc' );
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

sub run_tests {
    run( $^X, $prove, '-r', '-Ilib', 't' );
    return;
}

sub cover_test {
    my $scratch = tempdir( CLEANUP => 1 );
    {
       # Propagate instrumentation to the CLI subprocesses started by TAP tests.
        local $ENV{PERL5OPT} = ( $ENV{PERL5OPT} // q{} ) . ' -MDevel::Cover';
        local $ENV{DEVEL_COVER_OPTIONS} = "-db,$scratch,-select,^(lib|bin)/";
        run_tests();
    }
    require Devel::Cover::DB;
    require JSON::PP;
    my $db = Devel::Cover::DB->new( db => $scratch )->merge_runs;
    $db->calculate_summary( statement => 1 );
    my ( %files, $total, $covered );
    for my $source ( grep { m{\A(?: lib/.+ [.]pm | bin/.+ )\z}x } @source ) {
        my $summary = $db->summary( $source, 'statement' )
          or croak
"Perl coverage did not measure $source; exercise the shipped file in the TAP suite\n";
        my $count = $summary->{total};
        my $hit   = $count - ( $summary->{error} // 0 );
        $files{$source} =
          { statements => { total => $count, covered => $hit } };
        $total   += $count;
        $covered += $hit;
    }
    croak "Perl coverage did not measure project statements\n" if !$total;
    my $output = $ENV{WORKBENCH_COVERAGE_DIR} // 'coverage';
    make_path($output);
    my $report = File::Spec->catfile( $output, 'coverage-summary.json' );
    open my $handle, '>:raw', $report
      or croak "Cannot open Perl coverage summary: $!";
    print {$handle} JSON::PP::encode_json( \%files )
      or croak "Cannot write Perl coverage summary: $!";
    close $handle or croak "Cannot close Perl coverage summary: $!";
    open my $policy, '<:raw', 'workbench/quality.json'
      or croak "Cannot open Perl coverage policy: $!";
    my $contents = do { local $/ = undef; <$policy> };
    close $policy or croak "Cannot close Perl coverage policy: $!";
    my $floor = JSON::PP::decode_json($contents)->{coverage}{statements};
    croak "Invalid Perl statement coverage floor\n"
      if !defined $floor
      || $floor !~ /\A [0-9]+ (?:[.][0-9]+)? \z/x
      || $floor > 100;
    my $percentage = 100 * $covered / $total;
    printf "Perl statement coverage %.2f%%\n", $percentage;
    croak "Perl statement coverage is below $floor%\n" if $percentage < $floor;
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
    syntax           => sub { run( $^X, '-Ilib', '-c', $_ ) for @source },
    test             => \&run_tests,
    build            => \&package_install,
    release          => sub { package_install( $ARGV[1] ); },
    'release-verify' => sub { verify_install( $ARGV[1] ); },
    coverage         => \&cover_test,
    advisory         => \&audit_dependencies,
);
my $check = $checks{$role} // croak "Unknown Perl check role\n";
$check->();
