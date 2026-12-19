use v6.d;
unit module Workbench::Count;

use JSON::Fast:ver<0.17>:auth<cpan:TIMOTIMO>;

sub count-items(Str:D $json --> Int:D) is export {
    my $value = from-json($json);
    die "Expected a JSON array" unless $value ~~ Positional;
    $value.elems
}
