package RT::CustomFieldValues::RefreshExternalCFTest;

# Test-only "external data source" for RT-Extension-RefreshExternalCF's
# claude-tests. setup.pl installs it into RT's local/lib; it is not part of
# the extension.
#
# Values come from a JSON file standing in for a remote system:
#   <VarPath>/refresh-external-cf-tests/values.json   { "CF name": [ values ] }
# where a value is a name, or { name, category, description, ... }. Each
# field's list is cached in its own file (shared by all RT workers) until
# RefreshExternalValues (the refresh button) clears it. Every real fetch and
# cache clear is appended to calls.log in the same directory, which the
# tests read. Two switch files in that directory: "slow" (each fetch takes
# 4 seconds) and "fail" (the source dies).

use strict;
use warnings;
use base qw(RT::CustomFieldValues::External);
use JSON ();

sub TestDir { ( $RT::VarPath || '/opt/rt/var' ) . '/refresh-external-cf-tests' }
sub _source { $_[0]->TestDir . '/values.json' }
sub _cache_file { $_[0]->TestDir . '/cache-cf-' . ( $_[0]->{'__external_cf'} || 0 ) . '.json' }
sub _flag { -e $_[0]->TestDir . '/' . $_[1] }

sub _read_json {
    my ( undef, $file ) = @_;
    open my $fh, '<', $file or return;
    local $/;
    return eval { JSON::decode_json(<$fh>) };
}

sub _log {
    my ( $self, $msg ) = @_;
    RT->Logger->info("RefreshExternalCFTest: $msg");
    if ( open my $fh, '>>', $self->TestDir . '/calls.log' ) { print $fh "$msg\n" }
}

sub _cf_name { my $cf = $_[0]->CustomFieldObject; $cf ? $cf->Name : '?' }

# The field's entries in values.json, as hashes.
sub _entries {
    my $self = shift;
    my $data = $self->_read_json( $self->_source ) || {};
    my $list = $data->{ $self->_cf_name } || [];
    return map { ref $_ ? {%$_} : { name => $_ } } @$list;
}

sub SourceDescription { 'RefreshExternalCF test source (JSON file)' }

sub ExternalValues {
    my $self = shift;
    if ( my $cached = $self->_read_json( $self->_cache_file ) ) { return $cached }

    sleep 4 if $self->_flag('slow');
    die "Test source unavailable\n" if $self->_flag('fail');

    # RT renders one <optgroup> per run of identical categories, and its
    # cascade filter only uses the first optgroup per label, so keep each
    # category's values contiguous (stable sort by category).
    my @rows = $self->_entries;
    my $n = 0; $_->{_pos} = $n++ for @rows;
    @rows = sort { ( $a->{category} // '' ) cmp ( $b->{category} // '' ) or $a->{_pos} <=> $b->{_pos} } @rows;
    delete $_->{_pos} for @rows;
    my $i = 0;
    my $values = [ map { { %$_, sortorder => $i++ } } @rows ];
    $self->_log( "fetched " . @$values . " values for CF " . $self->_cf_name . " from the source" );

    if ( open my $fh, '>', $self->_cache_file ) { print $fh JSON::encode_json($values) }
    return $values;
}

sub RefreshExternalValues {
    my $self = shift;
    unlink $self->_cache_file;
    $self->_log( "cache cleared for CF " . $self->_cf_name );
}

1;
