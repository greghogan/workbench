package Workbench::Count;

use strict;
use warnings;
use Carp     qw(croak);
use JSON::XS ();

our $VERSION = '0.1.0';

sub count_json {
    my ($input) = @_;
    my $codec   = JSON::XS->new->canonical;
    my $items   = $codec->decode($input);
    croak "Expected a JSON array\n" if ref $items ne 'ARRAY';
    return $codec->encode( { count => scalar @{$items} } );
}

1;
