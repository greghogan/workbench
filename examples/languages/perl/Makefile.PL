#!/usr/bin/env perl
use strict;
use warnings;
use ExtUtils::MakeMaker;

WriteMakefile(
    NAME             => 'Workbench::Count',
    VERSION_FROM     => 'lib/Workbench/Count.pm',
    MIN_PERL_VERSION => '5.36.0',
    LICENSE          => 'apache_2_0',
    PREREQ_PM        => { 'JSON::XS' => '4.0' },
    EXE_FILES        => ['bin/workbench-count'],
);
