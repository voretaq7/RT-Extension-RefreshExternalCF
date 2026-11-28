package RT::CustomFieldValues::RefreshExternalCFTestScoped;

# Test-only source (see RefreshExternalCFTest.pm) that can also fetch one
# category: ExternalValuesForCategory, cached per category, and
# RefreshExternalValues( Category => ... ) for one category.

use strict;
use warnings;
use base qw(RT::CustomFieldValues::RefreshExternalCFTest);
use JSON ();
use Digest::MD5 qw(md5_hex);
use Encode ();

sub SourceDescription { 'RefreshExternalCF test source with per-category fetch (JSON file)' }

sub _category_cache_file {
    my ( $self, $category ) = @_;
    return $self->TestDir . '/cache-cf-' . ( $self->{'__external_cf'} || 0 ) . '-cat-'
        . md5_hex( Encode::encode_utf8($category) ) . '.json';
}

sub _category_values {
    my ( $self, $category ) = @_;
    my $i = 0;
    return [ map { { %$_, sortorder => $i++ } } grep { ( $_->{category} // '' ) eq $category } $self->_entries ];
}

sub ExternalValuesForCategory {
    my ( $self, $category ) = @_;
    if ( my $cached = $self->_read_json( $self->_category_cache_file($category) ) ) { return $cached }

    sleep 4 if $self->_flag('slow');
    die "Test source unavailable\n" if $self->_flag('fail');

    my $values = $self->_category_values($category);
    $self->_log( "fetched " . @$values . " values for CF " . $self->_cf_name . " category $category from the source" );
    if ( open my $fh, '>', $self->_category_cache_file($category) ) { print $fh JSON::encode_json($values) }
    return $values;
}

sub RefreshExternalValues {
    my $self = shift;
    my %args = @_;
    if ( defined $args{Category} ) {
        unlink $self->_category_cache_file( $args{Category} );
        $self->_log( "cache cleared for CF " . $self->_cf_name . " category $args{Category}" );
    }
    else {
        $self->SUPER::RefreshExternalValues(%args);
    }
}

1;
