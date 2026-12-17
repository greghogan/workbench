#!/usr/bin/env perl
use strict;
use warnings;
use Test::More;
use Workbench::Count ();

is Workbench::Count::count_json('[]'), '{"count":0}', 'counts an empty array';
is Workbench::Count::count_json('[1,{"id":2},null]'), '{"count":3}',
  'counts mixed JSON values';
my $object = eval { Workbench::Count::count_json('{}'); 1 };
ok !$object && $@ =~ /Expected\ a\ JSON\ array/x, 'rejects a JSON object';
my $malformed = eval { Workbench::Count::count_json('[broken'); 1 };
ok !$malformed && $@, 'rejects malformed JSON';
done_testing;
